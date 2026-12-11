import { afterEach, describe, expect, it } from 'vitest';
import {
  setupServer,
  signTwilioParams,
  type HttpApiTestServer,
} from '../harness/http-api-test-harness.js';

const CONFIG_ID = 'conv_configuration_01m9g59n0bff3vs5y9r1sj3xzb';

describe('freight demo preflight (no live calls)', () => {
  const servers: HttpApiTestServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
  });

  async function start(env?: Readonly<Record<string, string>>): Promise<HttpApiTestServer> {
    const server = await setupServer(env !== undefined ? { env } : {});
    servers.push(server);
    return server;
  }

  it('keeps the simulator routes unregistered unless enabled', async () => {
    const server = await start();
    const response = await server.app.inject({
      method: 'POST',
      url: '/twiml/sim-driver/in-transit',
      headers: {
        'x-twilio-signature': signTwilioParams('/twiml/sim-driver/in-transit', {}),
      },
    });
    expect(response.statusCode).toBe(404);
  });

  it('serves signed simulator TwiML when enabled', async () => {
    const server = await start({ DEMO_SIMULATOR_ENABLED: 'true' });
    const path = '/twiml/sim-driver/in-transit';
    const response = await server.app.inject({
      method: 'POST',
      url: path,
      headers: { 'x-twilio-signature': signTwilioParams(path, {}) },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).toContain('/v1/ws/sim-driver/in-transit');

    const unknown = await server.app.inject({
      method: 'POST',
      url: '/twiml/sim-driver/nope',
      headers: {
        'x-twilio-signature': signTwilioParams('/twiml/sim-driver/nope', {}),
      },
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('attaches the TAC conversation configuration to the AI participant', async () => {
    const server = await start({ TWILIO_CONVERSATION_CONFIG_ID: CONFIG_ID });
    const path =
      '/v1/webhooks/twilio/ai-participant' +
      '?campaignId=cmp_1&targetCallId=cmp_1%3At1';
    const response = await server.app.inject({
      method: 'POST',
      url: path,
      headers: { 'x-twilio-signature': signTwilioParams(path, {}) },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).toContain(`conversationConfiguration="${CONFIG_ID}"`);
  });

  it('omits the conversation configuration when unset', async () => {
    const server = await start();
    const path = '/v1/webhooks/twilio/ai-participant?campaignId=cmp_1&targetCallId=cmp_1%3At1';
    const response = await server.app.inject({
      method: 'POST',
      url: path,
      headers: { 'x-twilio-signature': signTwilioParams(path, {}) },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain('conversationConfiguration=');
  });
});
