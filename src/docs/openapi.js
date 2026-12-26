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
    '/health': {
      get: {
        summary: 'Health check',
        security: [],
        responses: { 200: { description: 'Service is healthy' } },
      },
    },
    '/api/auth/register': {
      post: {
        summary: 'Register a user (customer, restaurant, rider)',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password', 'name', 'role'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 6 },
                  name: { type: 'string' },
                  role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] },
                  lat: { type: 'number' },
                  lng: { type: 'number' },
                  capacity: { type: 'integer', minimum: 1, maximum: 10 },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'User created with JWT' }, 409: { description: 'Email already exists' } },
      },
    },
    '/api/auth/login': {
      post: {
        summary: 'Login and obtain JWT',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Authenticated with JWT' }, 401: { description: 'Invalid credentials' } },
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
                  items: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['name', 'qty', 'price'],
                      properties: {
                        name: { type: 'string' },
                        qty: { type: 'integer', minimum: 1 },
                        price: { type: 'integer', minimum: 0 },
                      },
                    },
                  },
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
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Order JSON with id, status, total' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' } },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        summary: 'Transition order status (PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED / CANCELLED)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: { type: 'string', enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Updated order' }, 403: { description: 'Forbidden' }, 409: { description: 'Illegal transition' } },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        summary: 'Live tracking SSE stream for order status, rider location, and multi-leg ETA',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'text/event-stream' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        summary: 'Ingest rider GPS ping',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['lat', 'lng'],
                properties: {
                  lat: { type: 'number', minimum: -90, maximum: 90 },
                  lng: { type: 'number', minimum: -180, maximum: 180 },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Location updated' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        summary: 'List pending dispatch offers for rider',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'List of offers' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        summary: 'Accept a dispatch offer',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { 200: { description: 'Offer accepted' }, 409: { description: 'Expired, capacity exceeded, or already assigned' } },
      },
    },
    '/api/payments/webhook': {
      post: {
        summary: 'Signed payment webhook (HMAC-SHA256 X-Signature header)',
        security: [],
        parameters: [
          { name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id', 'type', 'data'],
                properties: {
                  id: { type: 'string' },
                  type: { type: 'string', enum: ['payment.succeeded'] },
                  data: {
                    type: 'object',
                    required: ['order_id', 'amount'],
                    properties: {
                      order_id: { type: 'string', format: 'uuid' },
                      amount: { type: 'integer' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Webhook processed' }, 400: { description: 'Amount mismatch' }, 401: { description: 'Invalid signature' } },
      },
    },
    '/api/support/ask': {
      post: {
        summary: 'AI support grounded in real order data via tool calls (get_order_status, classify_delay_reason)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['order_id', 'question'],
                properties: {
                  order_id: { type: 'string', format: 'uuid' },
                  question: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Grounded answer, delay_reason, and tools_used' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/eval/actors': {
      post: {
        summary: 'Eval test hook to seed riders, restaurants, and customers (requires ENABLE_EVAL_HOOKS=true)',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['near'],
                properties: {
                  riders: { type: 'integer', minimum: 0, maximum: 500 },
                  restaurants: { type: 'integer', minimum: 0, maximum: 100 },
                  customers: { type: 'integer', minimum: 0, maximum: 500 },
                  rider_capacity: { type: 'integer', minimum: 1, maximum: 10 },
                  near: {
                    type: 'object',
                    required: ['lat', 'lng'],
                    properties: {
                      lat: { type: 'number' },
                      lng: { type: 'number' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'Seeded actors with tokens' }, 404: { description: 'Eval hooks disabled' } },
      },
    },
  },
};
