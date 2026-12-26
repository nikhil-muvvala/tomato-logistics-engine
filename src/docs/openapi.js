export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description: 'Order dispatch and live tracking backend for Tomato Live.',
  },
  servers: [{ url: '/' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/api/auth/register': {
      post: {
        summary: 'Register a user (customer, restaurant, rider, admin)',
        security: [],
        responses: { 201: { description: 'User created with JWT' } },
      },
    },
    '/api/auth/login': {
      post: {
        summary: 'Login and obtain JWT',
        security: [],
        responses: { 200: { description: 'Authenticated' } },
      },
    },
    '/api/orders': {
      post: {
        summary: 'Create an order (requires Idempotency-Key header)',
        parameters: [
          { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['restaurant_id', 'items', 'delivery_lat', 'delivery_lng'],
                properties: {
                  restaurant_id: { type: 'string', format: 'uuid' },
                  items: { type: 'array', items: { type: 'object' } },
                  delivery_lat: { type: 'number' },
                  delivery_lng: { type: 'number' },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'Order created' }, 200: { description: 'Idempotent replay' } },
      },
    },
    '/api/orders/{id}': {
      get: {
        summary: 'Get order details',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Order JSON with id, status, total' } },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        summary: 'Transition order status (PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED / CANCELLED)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Updated order' }, 409: { description: 'Illegal transition' } },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        summary: 'Live tracking SSE stream for order status, rider location, and ETA',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'text/event-stream' } },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        summary: 'Ingest rider GPS ping',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Location updated' } },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        summary: 'List pending dispatch offers for rider',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'List of offers' } },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        summary: 'Accept a dispatch offer',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'Offer accepted' }, 409: { description: 'Expired or already assigned' } },
      },
    },
    '/api/payments/webhook': {
      post: {
        summary: 'Signed payment webhook',
        security: [],
        responses: { 200: { description: 'Webhook processed' }, 401: { description: 'Invalid signature' } },
      },
    },
    '/api/support/ask': {
      post: {
        summary: 'AI support grounded in real order data',
        responses: { 200: { description: 'Grounded answer and delay classification' } },
      },
    },
    '/api/eval/actors': {
      post: {
        summary: 'Eval test hook to seed riders, restaurants, and customers',
        security: [],
        responses: { 201: { description: 'Seeded actors with tokens' } },
      },
    },
  },
};
