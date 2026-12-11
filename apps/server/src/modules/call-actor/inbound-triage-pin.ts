import type { Logger } from '../../infra/logger.js';
import type { InboundTriagePort } from './inbound-triage-port.js';

const PIN_LENGTH = 4;
// Only a whole utterance that is a 4-digit PIN counts; ordinary speech such
// as "we have an opening at 10:30" must still reach the LLM.
const SPOKEN_PIN_PATTERN =
  /^\s*(?:my\s+)?(?:pin\s*(?:is)?\s*)?(\d)[\s,.-]*(\d)[\s,.-]*(\d)[\s,.-]*(\d)\s*$/iu;

export interface TriagePinGateOptions {
  readonly port: InboundTriagePort;
  readonly logger: Logger;
  readonly emitText: (token: string, last: boolean) => void;
}

/** Owns triage PIN buffering, verification, and the verified/locked flags. */
export class TriagePinGate {
  private readonly options: TriagePinGateOptions;
  private buffer = '';
  private verified = false;
  private locked = false;

  public constructor(options: TriagePinGateOptions) {
    this.options = options;
  }

  public isVerified(): boolean { return this.verified; }
  public isLocked(): boolean { return this.locked; }

  /** Returns a spoken PIN from a whole utterance, if it is one. */
  public matchSpokenPin(utterance: string): string | undefined {
    const match = SPOKEN_PIN_PATTERN.exec(utterance);
    return match === null ? undefined : match.slice(1, 5).join('');
  }

  public async acceptDtmf(digit: string): Promise<void> {
    if (this.verified || this.locked) { return; }
    this.buffer += digit.replace(/\D/gu, '');
    if (this.buffer.length < PIN_LENGTH) { return; }
    const pin = this.buffer.slice(0, PIN_LENGTH);
    this.buffer = '';
    await this.verify(pin);
  }

  public async verify(pin: string): Promise<void> {
    try {
      const result = await this.options.port.verifyCampaignPin(pin);
      if (result.verified) {
        this.verified = true;
        this.options.emitText(
          'Thank you. I have verified your campaign. What would you like to do?',
          true,
        );
        return;
      }
      if (result.locked) {
        this.locked = true;
        this.options.emitText(
          'I cannot verify that PIN on this call. Please use the web Control Room. Goodbye.',
          true,
        );
        return;
      }
      this.options.emitText('That PIN did not match. Please try again.', true);
    } catch (err: unknown) {
      this.options.logger.warn(
        { err, event: 'triage_pin_verification_failed' },
        'PIN verification failed',
      );
      this.options.emitText('I could not verify that PIN right now. Please try again.', true);
    }
  }
}
