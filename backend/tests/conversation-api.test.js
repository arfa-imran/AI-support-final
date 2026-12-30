const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const Ticket = require('../src/models/Ticket');
const Conversation = require('../src/models/Conversation');
const ConversationMessage = require('../src/models/ConversationMessage');
const { generateToken } = require('../src/utils/jwt');
const { ROLES } = require('../src/middlewares/auth.middleware');

const TEST_DB_NAME = 'ai-customer-support-test';
const MAX_MESSAGE_LENGTH = 10000;
const TEST_TIMEOUT_MS = 30000;
const REQUEST_TIMEOUT_MS = 5000;
const DELETE_TIMEOUT_MS = 6000;

const hasPasswordHashField = (payload) =>
  Boolean(payload && typeof payload === 'object' && JSON.stringify(payload).includes('passwordHash'));

const raceWithTimeout = (promise, ms) => {
  let timer = null;
  return Promise.race([
    promise
      .then((value) => ({ timedOut: false, value }))
      .finally(() => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      }),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true, value: null }), ms);
    }),
  ]);
};

async function runConversationApiTests() {
  const results = [];
  let server = null;
  const createdUserIds = [];
  const createdTicketIds = [];
  const createdConversationIds = [];
  const createdMessageIds = [];
  let deletedUsersCount = 0;
  let deletedTicketsCount = 0;
  let deletedConversationsCount = 0;
  let deletedMessagesCount = 0;
  let cleanupStatus = 'NOT_RUN';
  let timeoutHandle = null;
  let timedOut = false;
  let executionSettled = false;
  let serverCloseTimedOut = false;
  let forcedTeardown = false;

  const abortController = new AbortController();

  const record = (id, name, passed, statusCode, details) => {
    const status = passed ? 'PASS' : 'FAIL';
    if (status === 'FAIL') {
      process.exitCode = 1;
    }
    results.push({ id, name, status, statusCode, details });
  };

  const throwIfAborted = () => {
    if (abortController.signal.aborted) {
      const error = new Error('Isolated Conversation API test aborted due to timeout');
      error.name = 'TestTimeoutError';
      throw error;
    }
  };

  const assertTestDatabase = () => {
    if (mongoose.connection.name !== TEST_DB_NAME) {
      throw new Error('Safety abort: database name does not match the isolated test database');
    }
  };

  const timestamp = Date.now();
  const userSpecs = [
    {
      key: 'customer1',
      role: ROLES.CUSTOMER,
      name: 'Conversation Test Customer One',
      email: `test.conversation.c1.${timestamp}@example.com`,
      password: `C1P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'customer2',
      role: ROLES.CUSTOMER,
      name: 'Conversation Test Customer Two',
      email: `test.conversation.c2.${timestamp}@example.com`,
      password: `C2P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'agent',
      role: ROLES.AGENT,
      name: 'Conversation Test Agent',
      email: `test.conversation.agent.${timestamp}@example.com`,
      password: `AgP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'admin',
      role: ROLES.ADMIN,
      name: 'Conversation Test Admin',
      email: `test.conversation.admin.${timestamp}@example.com`,
      password: `AdP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
  ];

  mongoose.set('maxTimeMS', 5000);

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      abortController.abort();
      const timeoutError = new Error(`Isolated Conversation API test exceeded ${TEST_TIMEOUT_MS}ms`);
      timeoutError.name = 'TestTimeoutError';
      reject(timeoutError);
    }, TEST_TIMEOUT_MS);
  });

  const executeTests = async () => {
    if (!config.mongodbUri) {
      throw new Error('MONGODB_URI is not configured');
    }

    await mongoose.connect(config.mongodbUri, {
      dbName: TEST_DB_NAME,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      socketTimeoutMS: 8000,
    });

    throwIfAborted();
    assertTestDatabase();

    const usersByKey = {};
    const tokensByKey = {};
    for (const spec of userSpecs) {
      throwIfAborted();
      assertTestDatabase();
      const passwordHash = await bcrypt.hash(spec.password, 10);
      const user = await User.create({
        name: spec.name,
        email: spec.email,
        passwordHash,
        role: spec.role,
        status: 'active',
      });
      createdUserIds.push(user._id);
      usersByKey[spec.key] = user;
      tokensByKey[spec.key] = generateToken({ userId: user._id, role: user.role });
    }

    const ticketMarker = crypto.randomBytes(4).toString('hex').toUpperCase();
    assertTestDatabase();
    const customer1Ticket = await Ticket.create({
      ticketNumber: `CONV-${timestamp}-${ticketMarker}-1`,
      user: usersByKey.customer1._id,
      subject: 'Customer one support issue',
      description: 'Linked ticket for conversation tests',
      status: 'open',
    });
    createdTicketIds.push(customer1Ticket._id);

    assertTestDatabase();
    const customer2Ticket = await Ticket.create({
      ticketNumber: `CONV-${timestamp}-${ticketMarker}-2`,
      user: usersByKey.customer2._id,
      subject: 'Customer two support issue',
      description: 'Cross-customer linked ticket test',
      status: 'open',
    });
    createdTicketIds.push(customer2Ticket._id);

    server = await new Promise((resolve, reject) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      instance.on('error', reject);
    });

    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/v1/conversations`;
    const request = async (method, path, token, body = undefined) => {
      throwIfAborted();
      assertTestDatabase();
      const headers = {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      };
      const signal = AbortSignal.any([
        abortController.signal,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]);
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      return { status: response.status, data: await response.json() };
    };

    const unauthenticated = await request('GET', '', null);
    const invalidId = await request('GET', '/bad-id', tokensByKey.customer1);
    const missingId = new mongoose.Types.ObjectId().toString();
    const missingConversation = await request('GET', `/${missingId}`, tokensByKey.customer1);
    record(
      '1',
      'GET /api/v1/conversations checks auth, invalid ID, and missing conversation -> 401/400/404',
      unauthenticated.status === 401 &&
        invalidId.status === 400 &&
        missingConversation.status === 404 &&
        !hasPasswordHashField(unauthenticated.data),
      missingConversation.status,
      {
        unauthenticatedStatus: unauthenticated.status,
        invalidIdStatus: invalidId.status,
        missingStatus: missingConversation.status,
      }
    );

    const invalidChannel = await request('POST', '', tokensByKey.customer1, {
      channel: 'sms',
    });
    const longTitle = await request('POST', '', tokensByKey.customer1, {
      title: 'x'.repeat(201),
    });
    const invalidMetadata = await request('POST', '', tokensByKey.customer1, {
      metadata: ['not', 'an', 'object'],
    });
    const spoofedCreateStatus = await request('POST', '', tokensByKey.customer1, {
      status: 'archived',
    });
    const crossCustomerCreate = await request('POST', '', tokensByKey.customer1, {
      customerId: String(usersByKey.customer2._id),
    });
    record(
      '2',
      'POST /api/v1/conversations validates fields and prevents customer spoofing -> 400/403',
      invalidChannel.status === 400 &&
        longTitle.status === 400 &&
        invalidMetadata.status === 400 &&
        spoofedCreateStatus.status === 400 &&
        crossCustomerCreate.status === 403,
      crossCustomerCreate.status,
      {
        invalidChannelStatus: invalidChannel.status,
        longTitleStatus: longTitle.status,
        invalidMetadataStatus: invalidMetadata.status,
        spoofedStatus: spoofedCreateStatus.status,
        crossCustomerStatus: crossCustomerCreate.status,
      }
    );

    const customer1Create = await request('POST', '', tokensByKey.customer1, {
      customerId: String(usersByKey.customer1._id),
      channel: 'api',
      title: '  Billing support  ',
      metadata: { source: 'portal' },
    });
    if (customer1Create.data.conversation && customer1Create.data.conversation._id) {
      createdConversationIds.push(customer1Create.data.conversation._id);
    }
    const customer1Conversation = customer1Create.data.conversation;
    const adminCreate = await request('POST', '', tokensByKey.admin, {
      customerId: String(usersByKey.customer2._id),
      title: 'Customer two conversation',
    });
    if (adminCreate.data.conversation && adminCreate.data.conversation._id) {
      createdConversationIds.push(adminCreate.data.conversation._id);
    }
    const customer2Conversation = adminCreate.data.conversation;
    record(
      '3',
      'POST /api/v1/conversations creates owned/staff conversations with safe defaults -> 201',
      customer1Create.status === 201 &&
        Boolean(customer1Conversation) &&
        String(customer1Conversation.customer._id) === String(usersByKey.customer1._id) &&
        customer1Conversation.channel === 'api' &&
        customer1Conversation.status === 'active' &&
        customer1Conversation.title === 'Billing support' &&
        customer1Conversation.messageCount === 0 &&
        customer1Conversation.lastMessageAt === null &&
        customer2Conversation &&
        adminCreate.status === 201 &&
        String(customer2Conversation.customer._id) === String(usersByKey.customer2._id) &&
        customer2Conversation.channel === 'web' &&
        !hasPasswordHashField(customer1Create.data) &&
        !hasPasswordHashField(adminCreate.data),
      adminCreate.status,
      {
        customerCreateStatus: customer1Create.status,
        customerOwnerMatches: Boolean(
          customer1Conversation &&
            String(customer1Conversation.customer._id) === String(usersByKey.customer1._id)
        ),
        customerStatus: customer1Conversation ? customer1Conversation.status : null,
        customerMessageCount: customer1Conversation
          ? customer1Conversation.messageCount
          : null,
        staffCreateStatus: adminCreate.status,
        staffCustomerMatches: Boolean(
          customer2Conversation &&
            String(customer2Conversation.customer._id) === String(usersByKey.customer2._id)
        ),
      }
    );

    const customerList = await request('GET', '', tokensByKey.customer1);
    const staffFilteredList = await request(
      'GET',
      `?customer=${usersByKey.customer1._id}&status=active&assignedTo=unassigned&page=1&limit=1`,
      tokensByKey.agent
    );
    const invalidListFilter = await request(
      'GET',
      '?status=unknown',
      tokensByKey.admin
    );
    const invalidCustomerList = await request(
      'GET',
      `?customer=${usersByKey.customer2._id}`,
      tokensByKey.customer1
    );
    const invalidListLimit = await request('GET', '?limit=101', tokensByKey.admin);
    record(
      '4',
      'GET /api/v1/conversations scopes customers and filters staff lists with pagination',
      customerList.status === 200 &&
        customerList.data.results === 1 &&
        customerList.data.conversations.every(
          (item) => String(item.customer._id || item.customer) === String(usersByKey.customer1._id)
        ) &&
        staffFilteredList.status === 200 &&
        staffFilteredList.data.results === 1 &&
        staffFilteredList.data.pagination.page === 1 &&
        staffFilteredList.data.pagination.limit === 1 &&
        staffFilteredList.data.pagination.total === 1 &&
        invalidListFilter.status === 400 &&
        invalidCustomerList.status === 403 &&
        invalidListLimit.status === 400 &&
        !hasPasswordHashField(customerList.data) &&
        !hasPasswordHashField(staffFilteredList.data),
      staffFilteredList.status,
      {
        customerResults: customerList.data.results,
        staffResults: staffFilteredList.data.results,
        pagination: staffFilteredList.data.pagination,
        invalidStatusFilter: invalidListFilter.status,
        crossCustomerFilter: invalidCustomerList.status,
        invalidLimit: invalidListLimit.status,
      }
    );

    const crossCustomerGet = await request(
      'GET',
      `/${customer1Conversation._id}`,
      tokensByKey.customer2
    );
    const ownerGet = await request(
      'GET',
      `/${customer1Conversation._id}`,
      tokensByKey.customer1
    );
    const staffGet = await request(
      'GET',
      `/${customer1Conversation._id}`,
      tokensByKey.agent
    );
    record(
      '5',
      'GET /api/v1/conversations/:id enforces ownership and permits staff -> 403/200',
      crossCustomerGet.status === 403 &&
        ownerGet.status === 200 &&
        staffGet.status === 200 &&
        !hasPasswordHashField(ownerGet.data) &&
        !hasPasswordHashField(staffGet.data),
      staffGet.status,
      {
        crossCustomerStatus: crossCustomerGet.status,
        ownerStatus: ownerGet.status,
        staffStatus: staffGet.status,
      }
    );

    const customerStatusSpoof = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.customer1,
      { status: 'archived' }
    );
    const customerAssignmentSpoof = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.customer1,
      { assignedTo: String(usersByKey.agent._id) }
    );
    const customerLinkSpoof = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.customer1,
      { linkedTicket: String(customer1Ticket._id) }
    );
    const customerTitleUpdate = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.customer1,
      { title: 'Updated customer title' }
    );
    record(
      '6',
      'PATCH /api/v1/conversations/:id limits customer updates and allows safe title edits',
      customerStatusSpoof.status === 403 &&
        customerAssignmentSpoof.status === 403 &&
        customerLinkSpoof.status === 403 &&
        customerTitleUpdate.status === 200 &&
        customerTitleUpdate.data.conversation.title === 'Updated customer title',
      customerTitleUpdate.status,
      {
        statusSpoof: customerStatusSpoof.status,
        assignmentSpoof: customerAssignmentSpoof.status,
        linkedTicketSpoof: customerLinkSpoof.status,
        safeTitleUpdate: customerTitleUpdate.status,
      }
    );

    const invalidStatus = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.admin,
      { status: 'closed' }
    );
    const invalidAssignee = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.admin,
      { assignedTo: 'bad-id' }
    );
    const missingAssignee = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.admin,
      { assignedTo: new mongoose.Types.ObjectId().toString() }
    );
    const customerAssignee = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.admin,
      { assignedTo: String(usersByKey.customer1._id) }
    );
    const missingLinkedTicket = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.admin,
      { linkedTicket: new mongoose.Types.ObjectId().toString() }
    );
    const crossLinkedTicket = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.admin,
      { linkedTicket: String(customer2Ticket._id) }
    );
    const staffUpdate = await request(
      'PATCH',
      `/${customer1Conversation._id}`,
      tokensByKey.admin,
      {
        status: 'escalated',
        assignedTo: String(usersByKey.agent._id),
        linkedTicket: String(customer1Ticket._id),
      }
    );
    record(
      '7',
      'PATCH /api/v1/conversations/:id validates staff status, assignment, and ticket links',
      invalidStatus.status === 400 &&
        invalidAssignee.status === 400 &&
        missingAssignee.status === 404 &&
        customerAssignee.status === 400 &&
        missingLinkedTicket.status === 404 &&
        crossLinkedTicket.status === 403 &&
        staffUpdate.status === 200 &&
        staffUpdate.data.conversation.status === 'escalated' &&
        String(staffUpdate.data.conversation.assignedTo._id) === String(usersByKey.agent._id) &&
        String(staffUpdate.data.conversation.linkedTicket._id) === String(customer1Ticket._id),
      staffUpdate.status,
      {
        invalidStatus: invalidStatus.status,
        invalidAssignee: invalidAssignee.status,
        missingAssignee: missingAssignee.status,
        customerAssignee: customerAssignee.status,
        missingLinkedTicket: missingLinkedTicket.status,
        crossCustomerTicket: crossLinkedTicket.status,
        validUpdate: staffUpdate.status,
      }
    );
    const assignedConversationList = await request(
      'GET',
      `?customer=${usersByKey.customer1._id}&status=escalated&assignedTo=${usersByKey.agent._id}`,
      tokensByKey.admin
    );
    record(
      '7a',
      'GET /api/v1/conversations filters by active staff assignment',
      assignedConversationList.status === 200 &&
        assignedConversationList.data.results === 1 &&
        String(assignedConversationList.data.conversations[0].assignedTo._id) ===
          String(usersByKey.agent._id),
      assignedConversationList.status,
      { assignedResults: assignedConversationList.data.results }
    );

    const invalidConversationId = await request(
      'POST',
      '/bad-id/messages',
      tokensByKey.customer1,
      { content: 'Should fail' }
    );
    const missingConversationMessage = await request(
      'POST',
      `/${new mongoose.Types.ObjectId().toString()}/messages`,
      tokensByKey.customer1,
      { content: 'Should fail' }
    );
    const crossCustomerMessage = await request(
      'POST',
      `/${customer2Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: 'Cross-customer message' }
    );
    const emptyContent = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: '  ' }
    );
    const tooLongContent = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: 'x'.repeat(MAX_MESSAGE_LENGTH + 1) }
    );
    const invalidMessageMetadata = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: 'Invalid metadata', metadata: [] }
    );
    const spoofedSender = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: 'Spoofed sender', sender: String(usersByKey.customer2._id) }
    );
    record(
      '8',
      'POST /api/v1/conversations/:id/messages checks IDs, access, and content -> 400/403/404',
      invalidConversationId.status === 400 &&
        missingConversationMessage.status === 404 &&
        crossCustomerMessage.status === 403 &&
        emptyContent.status === 400 &&
        tooLongContent.status === 400 &&
        invalidMessageMetadata.status === 400 &&
        spoofedSender.status === 400,
      invalidMessageMetadata.status,
      {
        invalidConversationId: invalidConversationId.status,
        missingConversation: missingConversationMessage.status,
        crossCustomer: crossCustomerMessage.status,
        emptyContent: emptyContent.status,
        tooLongContent: tooLongContent.status,
        invalidMetadata: invalidMessageMetadata.status,
        spoofedSender: spoofedSender.status,
      }
    );

    const spoofedAssistantRole = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: 'Spoof attempt', role: 'assistant' }
    );
    const spoofedSystemRole = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: 'Spoof attempt', role: 'system' }
    );
    const spoofedToolRole = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: 'Spoof attempt', role: 'tool' }
    );
    const spoofedSenderRole = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: 'Spoof attempt', senderRole: 'admin' }
    );
    const internalCustomerMessage = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      { content: 'Internal attempt', isInternal: true }
    );
    record(
      '9',
      'POST /api/v1/conversations/:id/messages blocks role spoofing and customer internal messages -> 403',
      spoofedAssistantRole.status === 403 &&
        spoofedSystemRole.status === 403 &&
        spoofedToolRole.status === 403 &&
        spoofedSenderRole.status === 403 &&
        internalCustomerMessage.status === 403,
      internalCustomerMessage.status,
      {
        assistantRole: spoofedAssistantRole.status,
        systemRole: spoofedSystemRole.status,
        toolRole: spoofedToolRole.status,
        senderRole: spoofedSenderRole.status,
        internalFlag: internalCustomerMessage.status,
      }
    );

    const customerMessage = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer1,
      {
        content: '  I need help with this order.  ',
        metadata: { source: 'portal' },
        attachments: [{ url: 'https://example.com/order.pdf', name: 'order.pdf' }],
      }
    );
    if (customerMessage.data.conversationMessage && customerMessage.data.conversationMessage._id) {
      createdMessageIds.push(customerMessage.data.conversationMessage._id);
    }
    const customerMessageDoc = customerMessage.data.conversationMessage;

    const agentMessage = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.agent,
      {
        content: 'We are reviewing this request.',
        role: 'assistant',
        toolCalls: [
          {
            id: 'call_lookup_1',
            name: 'lookup_order',
            arguments: { orderId: 'safe-test-id' },
          },
        ],
      }
    );
    if (agentMessage.data.conversationMessage && agentMessage.data.conversationMessage._id) {
      createdMessageIds.push(agentMessage.data.conversationMessage._id);
    }

    const systemMessage = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.admin,
      {
        content: 'Internal system trace',
        role: 'system',
      }
    );
    if (systemMessage.data.conversationMessage && systemMessage.data.conversationMessage._id) {
      createdMessageIds.push(systemMessage.data.conversationMessage._id);
    }

    const missingToolCallId = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.agent,
      {
        content: 'Tool result',
        role: 'tool',
      }
    );
    const toolMessage = await request(
      'POST',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.agent,
      {
        content: 'Tool result',
        role: 'tool',
        toolCallId: 'call_lookup_1',
      }
    );
    if (toolMessage.data.conversationMessage && toolMessage.data.conversationMessage._id) {
      createdMessageIds.push(toolMessage.data.conversationMessage._id);
    }

    record(
      '10',
      'POST /api/v1/conversations/:id/messages stores safe customer, assistant, system, and tool messages',
      customerMessage.status === 201 &&
        customerMessageDoc &&
        String(customerMessageDoc.sender._id) === String(usersByKey.customer1._id) &&
        customerMessageDoc.senderRole === ROLES.CUSTOMER &&
        customerMessageDoc.role === 'user' &&
        customerMessageDoc.content === 'I need help with this order.' &&
        customerMessageDoc.attachments.length === 1 &&
        agentMessage.status === 201 &&
        agentMessage.data.conversationMessage.role === 'assistant' &&
        agentMessage.data.conversationMessage.toolCalls.length === 1 &&
        systemMessage.status === 201 &&
        systemMessage.data.conversationMessage.isInternal === true &&
        missingToolCallId.status === 400 &&
        toolMessage.status === 201 &&
        toolMessage.data.conversationMessage.toolCallId === 'call_lookup_1' &&
        toolMessage.data.conversationMessage.isInternal === true &&
        !hasPasswordHashField(customerMessage.data) &&
        !hasPasswordHashField(agentMessage.data),
      toolMessage.status,
      {
        customerMessageStatus: customerMessage.status,
        customerRole: customerMessageDoc ? customerMessageDoc.role : null,
        customerSenderRole: customerMessageDoc ? customerMessageDoc.senderRole : null,
        assistantMessageStatus: agentMessage.status,
        toolCallCount: agentMessage.data.conversationMessage
          ? agentMessage.data.conversationMessage.toolCalls.length
          : 0,
        systemInternal: systemMessage.data.conversationMessage
          ? systemMessage.data.conversationMessage.isInternal
          : null,
        missingToolCallId: missingToolCallId.status,
        toolMessageStatus: toolMessage.status,
        toolMessageInternal: toolMessage.data.conversationMessage
          ? toolMessage.data.conversationMessage.isInternal
          : null,
        passwordHashAbsent:
          !hasPasswordHashField(customerMessage.data) &&
          !hasPasswordHashField(agentMessage.data),
      }
    );

    const customerMessages = await request(
      'GET',
      `/${customer1Conversation._id}/messages?page=1&limit=10`,
      tokensByKey.customer1
    );
    const customerPage1 = await request(
      'GET',
      `/${customer1Conversation._id}/messages?page=1&limit=1`,
      tokensByKey.customer1
    );
    const customerPage2 = await request(
      'GET',
      `/${customer1Conversation._id}/messages?page=2&limit=1`,
      tokensByKey.customer1
    );
    const staffMessages = await request(
      'GET',
      `/${customer1Conversation._id}/messages?page=1&limit=10`,
      tokensByKey.admin
    );
    const crossCustomerMessages = await request(
      'GET',
      `/${customer1Conversation._id}/messages`,
      tokensByKey.customer2
    );
    const invalidMessagePagination = await request(
      'GET',
      `/${customer1Conversation._id}/messages?page=0`,
      tokensByKey.customer1
    );
    const invalidMessageLimit = await request(
      'GET',
      `/${customer1Conversation._id}/messages?limit=101`,
      tokensByKey.customer1
    );

    const publicMessages = customerMessages.data.messages || [];
    const allMessages = staffMessages.data.messages || [];
    const chronological = publicMessages.every(
      (message, index) =>
        index === 0 ||
        new Date(publicMessages[index - 1].createdAt) <= new Date(message.createdAt)
    );
    const internalCount = allMessages.filter((message) => message.isInternal).length;

    const conversationAfterMessages = await request(
      'GET',
      `/${customer1Conversation._id}`,
      tokensByKey.customer1
    );
    const latestMessageAt = allMessages.reduce(
      (latest, message) => Math.max(latest, new Date(message.createdAt).getTime()),
      0
    );
    const conversationLastMessageAt = new Date(
      conversationAfterMessages.data.conversation.lastMessageAt
    ).getTime();
    record(
      '11',
      'GET /api/v1/conversations/:id/messages filters internal messages, paginates, and orders chronologically',
      customerMessages.status === 200 &&
        customerMessages.data.results === 2 &&
        publicMessages.every((message) => !message.isInternal) &&
        chronological &&
        customerPage1.status === 200 &&
        customerPage1.data.results === 1 &&
        customerPage1.data.pagination.total === 2 &&
        customerPage2.status === 200 &&
        customerPage2.data.results === 1 &&
        staffMessages.status === 200 &&
        staffMessages.data.results === 4 &&
        internalCount === 2 &&
        crossCustomerMessages.status === 403 &&
        invalidMessagePagination.status === 400 &&
        invalidMessageLimit.status === 400 &&
        conversationAfterMessages.data.conversation.messageCount === 4 &&
        conversationLastMessageAt >= latestMessageAt &&
        !hasPasswordHashField(customerMessages.data) &&
        !hasPasswordHashField(staffMessages.data),
      staffMessages.status,
      {
        customerVisibleMessages: customerMessages.data.results,
        customerPagination: customerPage1.data.pagination,
        customerPage2Results: customerPage2.data.results,
        staffVisibleMessages: staffMessages.data.results,
        internalMessages: internalCount,
        crossCustomerStatus: crossCustomerMessages.status,
        invalidPaginationStatus: invalidMessagePagination.status,
        invalidLimitStatus: invalidMessageLimit.status,
        chronological,
        messageCount: conversationAfterMessages.data.conversation.messageCount,
        lastMessageAtMatchesLatest: conversationLastMessageAt >= latestMessageAt,
      }
    );

    const customerArchive = await request(
      'PATCH',
      `/${customer1Conversation._id}/archive`,
      tokensByKey.customer1
    );
    const staffArchive = await request(
      'PATCH',
      `/${customer1Conversation._id}/archive`,
      tokensByKey.admin
    );
    record(
      '12',
      'PATCH /api/v1/conversations/:id/archive is staff-only and archives instead of deleting',
      customerArchive.status === 403 &&
        staffArchive.status === 200 &&
        staffArchive.data.conversation.status === 'archived' &&
        !hasPasswordHashField(staffArchive.data),
      staffArchive.status,
      {
        customerArchiveStatus: customerArchive.status,
        staffArchiveStatus: staffArchive.status,
        archivedStatus: staffArchive.data.conversation
          ? staffArchive.data.conversation.status
          : null,
      }
    );
  };

  const executionPromise = executeTests().finally(() => {
    executionSettled = true;
  });

  try {
    await Promise.race([executionPromise, timeoutPromise]);
  } catch (error) {
    process.exitCode = 1;
    record('ERROR', 'Test execution error', false, null, { errorName: error.name });
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }

    if (server) {
      try {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        const closeOutcome = await raceWithTimeout(
          new Promise((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
          }),
          3000
        );
        if (closeOutcome.timedOut) {
          serverCloseTimedOut = true;
          forcedTeardown = true;
          process.exitCode = 1;
          record('CLEANUP-SERVER', 'Close ephemeral HTTP server', false, null, {
            reason: 'HTTP server close timed out after 3000ms',
          });
        }
      } catch (error) {
        serverCloseTimedOut = true;
        forcedTeardown = true;
        process.exitCode = 1;
        record('CLEANUP-SERVER', 'Close ephemeral HTTP server', false, null, {
          errorName: error.name,
        });
      }
    }

    const totalExpectedDeletes =
      createdMessageIds.length +
      createdConversationIds.length +
      createdTicketIds.length +
      createdUserIds.length;

    if (timedOut || !executionSettled || serverCloseTimedOut) {
      forcedTeardown = true;
      process.exitCode = 1;
      cleanupStatus =
        'FAIL/SKIPPED: Timeout, unsettled execution, or server close timeout; skipped DB cleanup';
      record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
        reason: cleanupStatus,
      });
    } else if (totalExpectedDeletes === 0) {
      cleanupStatus = 'SKIPPED: No temporary records were created';
    } else if (
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME
    ) {
      let cleanupAborted = false;
      const deleteIds = async (ids, Model, counterName, label) => {
        for (const id of ids) {
          assertTestDatabase();
          const outcome = await raceWithTimeout(
            Model.deleteOne({ _id: id }).maxTimeMS(5000),
            DELETE_TIMEOUT_MS
          );
          if (outcome.timedOut) {
            cleanupAborted = true;
            forcedTeardown = true;
            process.exitCode = 1;
            cleanupStatus = `FAIL: ${label} deletion timed out; halted cleanup`;
            return;
          }
          if (counterName === 'messages') deletedMessagesCount += outcome.value.deletedCount || 0;
          if (counterName === 'conversations') {
            deletedConversationsCount += outcome.value.deletedCount || 0;
          }
          if (counterName === 'tickets') deletedTicketsCount += outcome.value.deletedCount || 0;
          if (counterName === 'users') deletedUsersCount += outcome.value.deletedCount || 0;
        }
      };

      try {
        await deleteIds(createdMessageIds, ConversationMessage, 'messages', 'Conversation message');
        if (!cleanupAborted) {
          await deleteIds(
            createdConversationIds,
            Conversation,
            'conversations',
            'Conversation'
          );
        }
        if (!cleanupAborted) {
          await deleteIds(createdTicketIds, Ticket, 'tickets', 'Ticket');
        }
        if (!cleanupAborted) {
          await deleteIds(createdUserIds, User, 'users', 'User');
        }

        if (!cleanupAborted) {
          const allDeleted =
            deletedMessagesCount === createdMessageIds.length &&
            deletedConversationsCount === createdConversationIds.length &&
            deletedTicketsCount === createdTicketIds.length &&
            deletedUsersCount === createdUserIds.length;
          cleanupStatus = allDeleted ? 'PASS' : 'FAIL';
          record(
            'CLEANUP',
            'Delete temporary messages, conversations, tickets, and users by exact _id',
            allDeleted,
            null,
            {
              expectedMessages: createdMessageIds.length,
              deletedMessagesCount,
              expectedConversations: createdConversationIds.length,
              deletedConversationsCount,
              expectedTickets: createdTicketIds.length,
              deletedTicketsCount,
              expectedUsers: createdUserIds.length,
              deletedUsersCount,
            }
          );
        } else {
          record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
            reason: cleanupStatus,
            deletedMessagesCount,
            deletedConversationsCount,
            deletedTicketsCount,
            deletedUsersCount,
          });
        }
      } catch (error) {
        forcedTeardown = true;
        process.exitCode = 1;
        cleanupStatus = 'FAIL: Cleanup query failed';
        record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
          errorName: error.name,
          deletedMessagesCount,
          deletedConversationsCount,
          deletedTicketsCount,
          deletedUsersCount,
        });
      }
    } else {
      cleanupStatus = 'FAIL';
      process.exitCode = 1;
      record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
        reason: 'Database disconnected or failed isolated database name guard',
      });
    }

    if (mongoose.connection.readyState !== 0) {
      try {
        const closeOutcome = await raceWithTimeout(
          mongoose.connection.close(forcedTeardown),
          forcedTeardown ? 2000 : 5000
        );
        if (closeOutcome.timedOut) {
          process.exitCode = 1;
          record('CLEANUP-DB', 'Close MongoDB connection', false, null, {
            reason: 'MongoDB close timed out',
          });
        }
      } catch (error) {
        process.exitCode = 1;
        record('CLEANUP-DB', 'Close MongoDB connection', false, null, {
          errorName: error.name,
        });
      }
    }

    console.log(
      JSON.stringify(
        {
          database: TEST_DB_NAME,
          cleanupStatus,
          deletedMessagesCount,
          deletedConversationsCount,
          deletedTicketsCount,
          deletedUsersCount,
          results,
        },
        null,
        2
      )
    );

    if (forcedTeardown) {
      setTimeout(() => process.exit(1), 50);
    }
  }
}

runConversationApiTests();
