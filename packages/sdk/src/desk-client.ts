import {
  ActiveCheckinRoundResponseSchema,
  CreateDispatcherRequestSchema,
  CreateDriverRequestSchema,
  DeskMessageSchema,
  DeskQueueResponseSchema,
  DeskThreadResponseSchema,
  DispatcherListResponseSchema,
  DispatcherSchema,
  DriverRosterResponseSchema,
  DriverSchema,
  JoinQueueItemRequestSchema,
  JoinQueueItemResponseSchema,
  LeaveQueueItemRequestSchema,
  LeaveQueueItemResponseSchema,
  PostDeskMessageRequestSchema,
  RelayToCallsRequestSchema,
  RelayToCallsResponseSchema,
  ShiftToggleRequestSchema,
  ShiftToggleResponseSchema,
  StartCheckinRoundRequestSchema,
  StartCheckinRoundResponseSchema,
  type ActiveCheckinRoundResponse,
  type CreateDispatcherRequest,
  type CreateDriverRequest,
  type DeskMessage,
  type DeskQueueResponse,
  type DeskThreadResponse,
  type Dispatcher,
  type DispatcherListResponse,
  type Driver,
  type DriverRosterResponse,
  type JoinQueueItemRequest,
  type JoinQueueItemResponse,
  type LeaveQueueItemRequest,
  type LeaveQueueItemResponse,
  type PostDeskMessageRequest,
  type RelayToCallsRequest,
  type RelayToCallsResponse,
  type ShiftToggleRequest,
  type ShiftToggleResponse,
  type StartCheckinRoundRequest,
  type StartCheckinRoundResponse,
} from '@swarm-voice/contracts';
import { HttpClient } from './http-client.js';

/** Desk, roster, thread, shift, and round calls. Composed into `SwarmClient`. */
export class DeskClient extends HttpClient {
  async getDeskQueue(): Promise<DeskQueueResponse> {
    const data = await this.requestJson('GET', '/v1/desk/queue');
    return DeskQueueResponseSchema.parse(data);
  }

  async joinDeskItem(
    itemId: string,
    input: JoinQueueItemRequest,
  ): Promise<JoinQueueItemResponse> {
    const validated = JoinQueueItemRequestSchema.parse(input);
    const path = `/v1/desk/queue/${encodeURIComponent(itemId)}/join`;
    const data = await this.requestJson('POST', path, validated);
    return JoinQueueItemResponseSchema.parse(data);
  }

  async leaveDeskItem(
    itemId: string,
    input: LeaveQueueItemRequest,
  ): Promise<LeaveQueueItemResponse> {
    const validated = LeaveQueueItemRequestSchema.parse(input);
    const path = `/v1/desk/queue/${encodeURIComponent(itemId)}/leave`;
    const data = await this.requestJson('POST', path, validated);
    return LeaveQueueItemResponseSchema.parse(data);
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

  async createDispatcher(input: CreateDispatcherRequest): Promise<Dispatcher> {
    const validated = CreateDispatcherRequestSchema.parse(input);
    const data = await this.requestJson('POST', '/v1/desk/dispatchers', validated);
    return DispatcherSchema.parse(data);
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

  async getActiveRound(): Promise<ActiveCheckinRoundResponse> {
    const data = await this.requestJson('GET', '/v1/desk/rounds/active');
    return ActiveCheckinRoundResponseSchema.parse(data);
  }

  async startRound(input: StartCheckinRoundRequest = { milestone: 'in_transit' }): Promise<StartCheckinRoundResponse> {
    const validated = StartCheckinRoundRequestSchema.parse(input);
    const data = await this.requestJson('POST', '/v1/desk/rounds', validated);
    return StartCheckinRoundResponseSchema.parse(data);
  }

  async relayToCalls(input: RelayToCallsRequest): Promise<RelayToCallsResponse> {
    const validated = RelayToCallsRequestSchema.parse(input);
    const data = await this.requestJson('POST', '/v1/desk/rounds/relay', validated);
    return RelayToCallsResponseSchema.parse(data);
  }
}
