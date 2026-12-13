import {
  CreateSwarmRequestSchema,
  CreateSwarmResponseSchema,
  ApproveCandidateRequestSchema,
  ApproveNearMissRequestSchema,
  ApproveNearMissResponseSchema,
  InjectFactsRequestSchema,
  InjectFactsResponseSchema,
  ListSwarmsResponseSchema,
  SharedBlackboardSchema,
  SwarmStatusResponseSchema,
  DeskQueueResponseSchema,
  DeskThreadResponseSchema,
  DeskMessageSchema,
  DriverRosterResponseSchema,
  DriverSchema,
  DispatcherListResponseSchema,
  CreateDriverRequestSchema,
  PostDeskMessageRequestSchema,
  TakeQueueItemRequestSchema,
  TakeQueueItemResponseSchema,
  ReassignQueueItemRequestSchema,
  ReassignQueueItemResponseSchema,
  CallbackQueueItemRequestSchema,
  CallbackQueueItemResponseSchema,
  ShiftToggleRequestSchema,
  ShiftToggleResponseSchema,
  type CreateSwarmRequest,
  type CreateSwarmResponse,
  type ApproveCandidateRequest,
  type ApproveNearMissRequest,
  type ApproveNearMissResponse,
  type InjectFactsRequest,
  type InjectFactsResponse,
  type ListSwarmsResponse,
  type SwarmStatusResponse,
  type DeskQueueResponse,
  type DeskThreadResponse,
  type DeskMessage,
  type DriverRosterResponse,
  type Driver,
  type DispatcherListResponse,
  type CreateDriverRequest,
  type PostDeskMessageRequest,
  type TakeQueueItemRequest,
  type TakeQueueItemResponse,
  type ReassignQueueItemRequest,
  type ReassignQueueItemResponse,
  type CallbackQueueItemRequest,
  type CallbackQueueItemResponse,
  type ShiftToggleRequest,
  type ShiftToggleResponse,
} from '@swarm-voice/contracts';
import { z } from 'zod';
import { LockConflictError, PolicyBlockedError, SwarmApiError } from './errors.js';
import { SwarmHandle } from './swarm-handle.js';

export interface SwarmClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchFn?: typeof fetch;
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

const NestedErrorSchema = z
  .object({
    code: z.string().optional(),
    message: z.string().optional(),
    details: z.unknown().optional(),
  })
  .passthrough();

const ErrorBodySchema = z
  .object({
    error: z.union([z.string(), NestedErrorSchema]).optional(),
    code: z.string().optional(),
    message: z.string().optional(),
  })
  .passthrough();

export class SwarmClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly webSocketFactory: ((url: string) => WebSocket) | undefined;

  constructor(options: SwarmClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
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
    const path =
      `/v1/swarms/${encodeURIComponent(campaignId)}/near-miss-approval`;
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

  async getDeskQueue(): Promise<DeskQueueResponse> {
    const data = await this.requestJson('GET', '/v1/desk/queue');
    return DeskQueueResponseSchema.parse(data);
  }

  async takeDeskItem(
    itemId: string,
    input: TakeQueueItemRequest,
  ): Promise<TakeQueueItemResponse> {
    const validated = TakeQueueItemRequestSchema.parse(input);
    const path = `/v1/desk/queue/${encodeURIComponent(itemId)}/take`;
    const data = await this.requestJson('POST', path, validated);
    return TakeQueueItemResponseSchema.parse(data);
  }

  async reassignDeskItem(
    itemId: string,
    input: ReassignQueueItemRequest,
  ): Promise<ReassignQueueItemResponse> {
    const validated = ReassignQueueItemRequestSchema.parse(input);
    const path = `/v1/desk/queue/${encodeURIComponent(itemId)}/reassign`;
    const data = await this.requestJson('POST', path, validated);
    return ReassignQueueItemResponseSchema.parse(data);
  }

  async callbackDeskItem(
    itemId: string,
    input: CallbackQueueItemRequest,
  ): Promise<CallbackQueueItemResponse> {
    const validated = CallbackQueueItemRequestSchema.parse(input);
    const path = `/v1/desk/queue/${encodeURIComponent(itemId)}/callback`;
    const data = await this.requestJson('POST', path, validated);
    return CallbackQueueItemResponseSchema.parse(data);
  }

  async listDeskThread(itemId: string): Promise<DeskThreadResponse> {
    const path = `/v1/desk/queue/${encodeURIComponent(itemId)}/thread`;
    const data = await this.requestJson('GET', path);
    return DeskThreadResponseSchema.parse(data);
  }

  async postDeskMessage(
    itemId: string,
    input: PostDeskMessageRequest,
  ): Promise<DeskMessage> {
    const validated = PostDeskMessageRequestSchema.parse(input);
    const path = `/v1/desk/queue/${encodeURIComponent(itemId)}/thread`;
    const data = await this.requestJson('POST', path, validated);
    return DeskMessageSchema.parse(data);
  }

  async listDrivers(): Promise<DriverRosterResponse> {
    const data = await this.requestJson('GET', '/v1/desk/drivers');
    return DriverRosterResponseSchema.parse(data);
  }

  async addDriver(input: CreateDriverRequest): Promise<Driver> {
    const validated = CreateDriverRequestSchema.parse(input);
    const data = await this.requestJson('POST', '/v1/desk/drivers', validated);
    return DriverSchema.parse(data);
  }

  async removeDriver(driverId: string): Promise<void> {
    const path = `/v1/desk/drivers/${encodeURIComponent(driverId)}`;
    await this.requestJson('DELETE', path);
  }

  async listDispatchers(): Promise<DispatcherListResponse> {
    const data = await this.requestJson('GET', '/v1/desk/dispatchers');
    return DispatcherListResponseSchema.parse(data);
  }

  async setDispatcherShift(
    dispatcherId: string,
    input: ShiftToggleRequest,
  ): Promise<ShiftToggleResponse> {
    const validated = ShiftToggleRequestSchema.parse(input);
    const path = `/v1/desk/dispatchers/${encodeURIComponent(dispatcherId)}/shift`;
    const data = await this.requestJson('POST', path, validated);
    return ShiftToggleResponseSchema.parse(data);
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

  private async requestJson(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
    };
    if (idempotencyKey !== undefined) {
      headers['Idempotency-Key'] = idempotencyKey;
    }
    const init: RequestInit = {
      method,
      headers,
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const response = await this.fetchFn(`${this.baseUrl}${path}`, init);
    if (!response.ok) {
      await this.throwMappedError(response);
    }

    const text = await response.text();
    if (text.length === 0) {
      return undefined;
    }
    return z.unknown().parse(JSON.parse(text));
  }

  private async throwMappedError(response: Response): Promise<never> {
    let rawBody: unknown;
    try {
      rawBody = await response.json();
    } catch {
      rawBody = undefined;
    }

    const parsed = ErrorBodySchema.safeParse(rawBody);
    const nestedError =
      parsed.success && typeof parsed.data.error === 'object' ? parsed.data.error : undefined;
    const flatError =
      parsed.success && typeof parsed.data.error === 'string' ? parsed.data.error : undefined;
    const code = parsed.success
      ? (nestedError?.code ?? parsed.data.code ?? 'API_ERROR')
      : 'API_ERROR';
    const message = parsed.success
      ? (nestedError?.message ??
        parsed.data.message ??
        flatError ??
        `HTTP ${response.status}`)
      : `HTTP ${response.status}`;

    if (response.status === 409 || code === 'LOCK_CONFLICT') {
      throw new LockConflictError(message, rawBody);
    }
    if (response.status === 422 || code === 'POLICY_BLOCKED' || code === 'POLICY_VIOLATION') {
      throw new PolicyBlockedError(message, response.status, rawBody);
    }
    throw new SwarmApiError(message, response.status, code, rawBody);
  }
}
