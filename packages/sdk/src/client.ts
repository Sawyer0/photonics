import {
  ApproveCandidateRequestSchema,
  ApproveNearMissRequestSchema,
  ApproveNearMissResponseSchema,
  CreateSwarmRequestSchema,
  CreateSwarmResponseSchema,
  InjectFactsRequestSchema,
  InjectFactsResponseSchema,
  ListSwarmsResponseSchema,
  SharedBlackboardSchema,
  SwarmStatusResponseSchema,
  type ApproveCandidateRequest,
  type ApproveNearMissRequest,
  type ApproveNearMissResponse,
  type CreateSwarmRequest,
  type CreateSwarmResponse,
  type InjectFactsRequest,
  type InjectFactsResponse,
  type ListSwarmsResponse,
  type SwarmStatusResponse,
} from '@swarm-voice/contracts';
import { DeskClient } from './desk-client.js';
import type { HttpClientOptions } from './http-client.js';
import { SwarmHandle } from './swarm-handle.js';

export interface SwarmClientOptions extends HttpClientOptions {
  webSocketFactory?: (url: string) => WebSocket;
}

export interface MutationRequestOptions {
  idempotencyKey?: string;
}

export interface TakeoverCallOptions extends MutationRequestOptions {
  user_endpoint?: string;
  conference_sid?: string;
  ai_participant_call_sid?: string;
}

/** Campaign calls plus the desk surface inherited from `DeskClient`. */
export class SwarmClient extends DeskClient {
  private readonly webSocketFactory: ((url: string) => WebSocket) | undefined;

  constructor(options: SwarmClientOptions) {
    super(options);
    this.webSocketFactory = options.webSocketFactory;
  }

  async createSwarm(
    input: CreateSwarmRequest,
    options?: MutationRequestOptions,
  ): Promise<CreateSwarmResponse> {
    const validated = CreateSwarmRequestSchema.parse(input);
    const idempotencyKey = options?.idempotencyKey ?? globalThis.crypto.randomUUID();
    const data = await this.requestJson('POST', '/v1/swarms', validated, idempotencyKey);
    return CreateSwarmResponseSchema.parse(data);
  }

  async listSwarms(): Promise<ListSwarmsResponse> {
    const data = await this.requestJson('GET', '/v1/swarms');
    return ListSwarmsResponseSchema.parse(data);
  }

  async getSwarm(campaignId: string): Promise<SwarmStatusResponse> {
    const path = `/v1/swarms/${encodeURIComponent(campaignId)}`;
    const data = await this.requestJson('GET', path);
    return SwarmStatusResponseSchema.parse(data);
  }

  async injectFacts(
    campaignId: string,
    input: InjectFactsRequest,
    options?: MutationRequestOptions,
  ): Promise<InjectFactsResponse> {
    const validated = InjectFactsRequestSchema.parse(input);
    const idempotencyKey = options?.idempotencyKey ?? globalThis.crypto.randomUUID();
    const path = `/v1/swarms/${encodeURIComponent(campaignId)}/facts`;
    const data = await this.requestJson('POST', path, validated, idempotencyKey);
    return InjectFactsResponseSchema.parse(data);
  }

  async takeoverCall(
    campaignId: string,
    callId: string,
    options: TakeoverCallOptions = {},
  ): Promise<void> {
    const { idempotencyKey: providedKey, ...body } = options;
    const idempotencyKey = providedKey ?? globalThis.crypto.randomUUID();
    const path =
      `/v1/swarms/${encodeURIComponent(campaignId)}` +
      `/calls/${encodeURIComponent(callId)}/takeover`;
    await this.requestJson('POST', path, body, idempotencyKey);
  }

  async approveCandidate(
    campaignId: string,
    targetCallId: string,
    options?: MutationRequestOptions,
  ): Promise<void> {
    const body: ApproveCandidateRequest = { target_call_id: targetCallId };
    const validated = ApproveCandidateRequestSchema.parse(body);
    const idempotencyKey = options?.idempotencyKey ?? globalThis.crypto.randomUUID();
    const path = `/v1/swarms/${encodeURIComponent(campaignId)}/approval`;
    const data = await this.requestJson('POST', path, validated, idempotencyKey);
    SharedBlackboardSchema.parse(data);
  }

  async approveNearMiss(
    campaignId: string,
    targetCallId: string,
    constraintField: string,
    options?: MutationRequestOptions,
  ): Promise<ApproveNearMissResponse> {
    const body: ApproveNearMissRequest = {
      target_call_id: targetCallId,
      constraint_field: constraintField,
    };
    const validated = ApproveNearMissRequestSchema.parse(body);
    const idempotencyKey = options?.idempotencyKey ?? globalThis.crypto.randomUUID();
    const path = `/v1/swarms/${encodeURIComponent(campaignId)}/near-miss-approval`;
    const data = await this.requestJson('POST', path, validated, idempotencyKey);
    return ApproveNearMissResponseSchema.parse(data);
  }

  async cancelSwarm(
    campaignId: string,
    options?: MutationRequestOptions,
  ): Promise<void> {
    const idempotencyKey = options?.idempotencyKey ?? globalThis.crypto.randomUUID();
    const path = `/v1/swarms/${encodeURIComponent(campaignId)}/cancel`;
    await this.requestJson('POST', path, {}, idempotencyKey);
  }

  subscribe(campaignId: string): SwarmHandle {
    return new SwarmHandle({
      campaignId,
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      fetchFn: this.fetchFn,
      ...(this.webSocketFactory !== undefined
        ? { webSocketFactory: this.webSocketFactory }
        : {}),
    });
  }
}
