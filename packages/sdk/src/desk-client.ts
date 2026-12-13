import {
  CallbackQueueItemRequestSchema,
  CallbackQueueItemResponseSchema,
  CreateDriverRequestSchema,
  DeskMessageSchema,
  DeskQueueResponseSchema,
  DeskThreadResponseSchema,
  DispatcherListResponseSchema,
  DriverRosterResponseSchema,
  DriverSchema,
  PostDeskMessageRequestSchema,
  ReassignQueueItemRequestSchema,
  ReassignQueueItemResponseSchema,
  ShiftToggleRequestSchema,
  ShiftToggleResponseSchema,
  TakeQueueItemRequestSchema,
  TakeQueueItemResponseSchema,
  type CallbackQueueItemRequest,
  type CallbackQueueItemResponse,
  type CreateDriverRequest,
  type DeskMessage,
  type DeskQueueResponse,
  type DeskThreadResponse,
  type DispatcherListResponse,
  type Driver,
  type DriverRosterResponse,
  type PostDeskMessageRequest,
  type ReassignQueueItemRequest,
  type ReassignQueueItemResponse,
  type ShiftToggleRequest,
  type ShiftToggleResponse,
  type TakeQueueItemRequest,
  type TakeQueueItemResponse,
} from '@swarm-voice/contracts';
import { HttpClient } from './http-client.js';

/** Desk, roster, thread, and shift calls. Composed into `SwarmClient`. */
export class DeskClient extends HttpClient {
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
}
