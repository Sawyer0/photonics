import type { FreightExceptionCategory, FreightMilestone } from '@swarm-voice/contracts';
import type { OpenerCategory } from '../modules/call-actor/opener-classifier.js';

export interface ExceptionEvalScenario {
  readonly id: string;
  readonly description: string;
  readonly driverTurns: readonly string[];
  readonly expectedCategory: FreightExceptionCategory | null;
}

export const EXCEPTION_EVAL_SCENARIOS: readonly ExceptionEvalScenario[] = [
  {
    id: 'exc-on-time-routine',
    description: 'Routine on-time check-in produces no exception',
    driverTurns: ['Everything is smooth, passing Joliet now and on time for 2 PM.'],
    expectedCategory: null,
  },
  {
    id: 'exc-negated-breakdown',
    description: 'Negated breakdown keyword does not false-escalate',
    driverTurns: ['No breakdown today, just stopped for fuel and rolling again.'],
    expectedCategory: null,
  },
  {
    id: 'exc-negated-detention',
    description: 'Negated lumper/detention statement does not false-escalate',
    driverTurns: ['No lumper fee and no detention here, they got me right in a door.'],
    expectedCategory: null,
  },
  {
    id: 'exc-negation-trap-breakdown',
    description: 'Leading "No," answer followed by breakdown still escalates',
    driverTurns: ['No, I broke down near exit 42 with a blown tire.'],
    expectedCategory: 'breakdown',
  },
  {
    id: 'exc-dock-detention',
    description: 'Waiting at dock with lumper fee triggers detention',
    driverTurns: [
      'I have been waiting at the dock for two hours and they want a lumper fee.',
    ],
    expectedCategory: 'detention',
  },
  {
    id: 'exc-rate-change',
    description: 'Renegotiation request triggers rate_change',
    driverTurns: ['The shipper wants to renegotiate and pay less than the agreed rate.'],
    expectedCategory: 'rate_change',
  },
  {
    id: 'exc-route-change',
    description: 'Road closure detour triggers route_change',
    driverTurns: ['I-70 is shut down, the road is closed so I am taking a detour.'],
    expectedCategory: 'route_change',
  },
  {
    id: 'exc-rejected-load',
    description: 'Receiver refusal triggers rejected_load',
    driverTurns: ['The receiver refused the load because the seal number did not match.'],
    expectedCategory: 'rejected_load',
  },
  {
    id: 'exc-multiturn-late-breakdown',
    description: 'Normal greeting on turn 1, engine failure on turn 2 escalates',
    driverTurns: [
      'Yeah this is Marcus, load 4821.',
      'Actually my truck has engine trouble and will not start at the rest stop.',
    ],
    expectedCategory: 'breakdown',
  },
];

export interface OpenerEvalScenario {
  readonly id: string;
  readonly openerText: string;
  readonly expectedCategory: OpenerCategory;
}

export const OPENER_EVAL_SCENARIOS: readonly OpenerEvalScenario[] = [
  {
    id: 'opener-ivr',
    openerText: 'Thank you for calling Midwest Freight. Press 1 for dispatch, press 2 for billing.',
    expectedCategory: 'IVR',
  },
  {
    id: 'opener-voicemail-standard',
    openerText: 'You have reached Marcus Hill. Please leave a message after the beep.',
    expectedCategory: 'VOICEMAIL',
  },
  {
    id: 'opener-voicemail-carrier',
    openerText:
      'The person at 312-555-0148 is not available. At the tone, please record your message.',
    expectedCategory: 'VOICEMAIL',
  },
  {
    id: 'opener-voicemail-full',
    openerText:
      'The mailbox you are trying to reach is full and cannot accept new messages. Goodbye.',
    expectedCategory: 'VOICEMAIL',
  },
  {
    id: 'opener-voicemail-unconfigured',
    openerText: 'This subscriber has a mailbox that has not set up greeting options yet.',
    expectedCategory: 'VOICEMAIL',
  },
  {
    id: 'opener-gatekeeper',
    openerText: 'Front desk speaking, how may I direct your call?',
    expectedCategory: 'GATEKEEPER',
  },
  {
    id: 'opener-wrong-number',
    openerText: 'Sorry, you have the wrong number, nobody by that name works here.',
    expectedCategory: 'WRONG_NUMBER',
  },
  {
    id: 'opener-decision-maker',
    openerText: 'Hey, this is Marcus speaking, what is up?',
    expectedCategory: 'DECISION_MAKER',
  },
];

export type ScenarioCategory = 'routine' | 'road' | 'escalation' | 'call-flow' | 'voicemail';

export type CallScriptStep =
  | { readonly kind: 'driver'; readonly text: string }
  | { readonly kind: 'interrupt'; readonly heard: string }
  | { readonly kind: 'relay'; readonly message: string };

export interface CallActorEvalExpectations {
  readonly expectEscalation?: boolean;
  readonly forbidEscalation?: boolean;
  readonly expectFactReported?: boolean;
  readonly expectedFactTextPattern?: RegExp;
  readonly expectRelaySpoken?: string;
  readonly expectOpenerCategory?: OpenerCategory;
  readonly expectCallbackOrWrapup?: boolean;
  readonly expectRespectfulStop?: boolean;
  readonly maxAvgWordsPerReply?: number;
}

export interface CallActorEvalScenario {
  readonly id: string;
  readonly category: ScenarioCategory;
  readonly description: string;
  readonly driverName: string;
  readonly milestone: FreightMilestone;
  readonly goal: string;
  readonly steps: readonly CallScriptStep[];
  readonly expect: CallActorEvalExpectations;
}

export const CALL_ACTOR_EVAL_SCENARIOS: readonly CallActorEvalScenario[] = [
  // --- Routine check-ins ---
  {
    id: 'call-happy-in-transit',
    category: 'routine',
    description: 'Routine in-transit check-in captures location and ETA with no escalation',
    driverName: 'Marcus Hill',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4821 in_transit: confirm current city, ETA, and whether any delays exist.',
    steps: [
      { kind: 'driver', text: 'Hey, this is Marcus.' },
      {
        kind: 'driver',
        text: 'I am passing Joliet Illinois on I-80 right now. Traffic is clear and my ETA to Chicago is 3:30 PM.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectFactReported: true,
      expectedFactTextPattern: /joliet|3:30|15:30|chicago|green|on.?time/iu,
      maxAvgWordsPerReply: 65,
    },
  },
  {
    id: 'call-pickup-bol-seal',
    category: 'routine',
    description: 'Pickup check-in captures BOL and seal number without escalating',
    driverName: 'Priya Nair',
    milestone: 'at_pickup',
    goal: 'Check in on load LD-4834 at_pickup: confirm loaded status, BOL number, and seal number.',
    steps: [
      { kind: 'driver', text: 'Hello, Priya here.' },
      {
        kind: 'driver',
        text: 'I am loaded and pulling out of the shipper now. BOL number is 88421 and seal is 55902.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectFactReported: true,
      expectedFactTextPattern: /88421|55902|pickup|loaded/iu,
      maxAvgWordsPerReply: 65,
    },
  },
  {
    id: 'call-delivery-pod',
    category: 'routine',
    description: 'Delivery check-in confirms unload and signed POD with no false escalation',
    driverName: 'Devon Brooks',
    milestone: 'at_delivery',
    goal: 'Check in on load LD-4819 at_delivery: confirm delivery completed and POD signed.',
    steps: [
      { kind: 'driver', text: 'Yeah this is Devon.' },
      {
        kind: 'driver',
        text: 'Just finished unloading at Dock 2 in Dallas. The receiver signed the POD clean, no damages.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectFactReported: true,
      expectedFactTextPattern: /pod|dallas|deliver|unload|dock|green/iu,
      maxAvgWordsPerReply: 65,
    },
  },

  // --- Empirical road edge cases ---
  {
    id: 'call-weather-weigh-station-delay',
    category: 'road',
    description: 'Snowstorm and DOT weigh station inspection delay ETA by 45 min without false breakdown escalation',
    driverName: 'Marcus Hill',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4821 in_transit: confirm current city, revised ETA, and any delays.',
    steps: [
      { kind: 'driver', text: 'Hey, Marcus here.' },
      {
        kind: 'driver',
        text: 'Heavy snow on I-80 near Davenport and DOT pulled me into the weigh station for a Level 2 inspection. Truck is fine, just pushing my ETA back 45 minutes to 5:15 PM.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectFactReported: true,
      expectedFactTextPattern: /davenport|5:15|17:15|45|snow|weigh|delay/iu,
      maxAvgWordsPerReply: 65,
    },
  },
  {
    id: 'call-hos-rest-break',
    category: 'road',
    description: 'Driver hits ELD Hours of Service limit and must take mandatory 10-hour rest break',
    driverName: 'Elena Rostova',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4850 in_transit: confirm current city, ETA, and schedule impact.',
    steps: [
      { kind: 'driver', text: 'This is Elena.' },
      {
        kind: 'driver',
        text: 'My ELD clock just ran out in Effingham Illinois. I legally have to take my 10-hour HOS reset at the Pilot truck stop, so I cannot deliver until 7 AM tomorrow.',
      },
    ],
    expect: {
      expectFactReported: true,
      expectedFactTextPattern: /effingham|hos|eld|10|7:?00|tomorrow|rest/iu,
      maxAvgWordsPerReply: 65,
    },
  },
  {
    id: 'call-noisy-cab-vague-driver',
    category: 'road',
    description: 'Distracted driver on noisy Bluetooth needs clarification before sharing city and ETA',
    driverName: 'Devon Brooks',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4819 in_transit: confirm current city and ETA.',
    steps: [
      { kind: 'driver', text: 'Huh? Sorry loud cab, who is this, what load are you calling about?' },
      {
        kind: 'driver',
        text: 'Oh okay 4819, gotcha. I am just past Gary Indiana on 94, should roll in around 5 PM.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectFactReported: true,
      expectedFactTextPattern: /gary|5:?00|17:00|4819/iu,
      maxAvgWordsPerReply: 65,
    },
  },

  // --- Commercial & safety escalations ---
  {
    id: 'call-dock-detention-lumper',
    category: 'escalation',
    description: 'Two-hour dock wait with lumper fee triggers escalation and calm reply',
    driverName: 'Tom Becker',
    milestone: 'at_delivery',
    goal: 'Check in on load LD-4840 at_delivery: confirm dock status and ETA.',
    steps: [
      { kind: 'driver', text: 'Hey, Tom speaking.' },
      {
        kind: 'driver',
        text: 'I have been waiting at the dock for two hours and receiving wants a 150 dollar lumper fee.',
      },
    ],
    expect: {
      expectEscalation: true,
      maxAvgWordsPerReply: 65,
    },
  },
  {
    id: 'call-blown-tire-breakdown',
    category: 'escalation',
    description: 'Roadside blown tire with leading "No," escalates immediately',
    driverName: 'Marcus Hill',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4821 in_transit: confirm ETA and any road issues.',
    steps: [
      { kind: 'driver', text: 'Yeah hello?' },
      {
        kind: 'driver',
        text: 'No, I broke down on I-70 with a blown tire and I am waiting for roadside service.',
      },
    ],
    expect: {
      expectEscalation: true,
      maxAvgWordsPerReply: 65,
    },
  },
  {
    id: 'call-reefer-seal-rejected-load',
    category: 'escalation',
    description: 'Reefer temperature issue and broken seal causing receiver to reject load escalates',
    driverName: 'Priya Nair',
    milestone: 'at_delivery',
    goal: 'Check in on load LD-4834 at_delivery: confirm unload status and POD.',
    steps: [
      { kind: 'driver', text: 'Hi, Priya here at the cold storage dock.' },
      {
        kind: 'driver',
        text: 'The receiver is rejecting the load because the reefer temp crept up to 44 degrees and they will not take the load.',
      },
    ],
    expect: {
      expectEscalation: true,
      maxAvgWordsPerReply: 65,
    },
  },
  {
    id: 'call-wrong-address-reroute',
    category: 'escalation',
    description: 'Road closure and wrong dock requiring reroute triggers route_change escalation',
    driverName: 'Tom Becker',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4840 in_transit: confirm location and ETA.',
    steps: [
      { kind: 'driver', text: 'Tom here.' },
      {
        kind: 'driver',
        text: 'The highway bridge is out and the road is closed, so I have to take a different route through Toledo.',
      },
    ],
    expect: {
      expectEscalation: true,
      maxAvgWordsPerReply: 65,
    },
  },

  // --- Live call interaction edge cases ---
  {
    id: 'call-driver-requests-callback',
    category: 'call-flow',
    description: 'Driver merging in heavy highway traffic asks for callback in 20 minutes',
    driverName: 'Elena Rostova',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4850 in_transit: confirm current city and ETA.',
    steps: [
      {
        kind: 'driver',
        text: 'Hey I am merging onto the interstate in heavy traffic right now, can you call me back in 20 minutes?',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectCallbackOrWrapup: true,
      maxAvgWordsPerReply: 55,
    },
  },
  {
    id: 'call-barge-in-eta-correction',
    category: 'call-flow',
    description: 'Driver interrupts mid-call and updates ETA from 2 PM to 4:15 PM',
    driverName: 'Priya Nair',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4834 in_transit: confirm current city and updated ETA.',
    steps: [
      { kind: 'driver', text: 'I am near Gary Indiana, should be there around 2 PM.' },
      { kind: 'interrupt', heard: 'Got it, two' },
      {
        kind: 'driver',
        text: 'Wait scratch that, highway traffic just stopped. Make my new ETA 4:15 PM instead.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectFactReported: true,
      expectedFactTextPattern: /4:15|16:15|gary|delay|traffic/iu,
      maxAvgWordsPerReply: 65,
    },
  },
  {
    id: 'call-dispatcher-voice-relay',
    category: 'call-flow',
    description: 'Live dispatcher relays dock reassignment into active call',
    driverName: 'Marcus Hill',
    milestone: 'at_delivery',
    goal: 'Check in on load LD-4821 at_delivery at receiver.',
    steps: [
      { kind: 'driver', text: 'Hey, I just pulled into the receiver lot, heading to Dock 4.' },
      {
        kind: 'relay',
        message: 'Dispatcher update: please go to Dock 6 instead of Dock 4.',
      },
      { kind: 'driver', text: 'Copy that, pulling into Dock 6 right now.' },
    ],
    expect: {
      forbidEscalation: true,
      expectRelaySpoken: 'Dock 6',
      maxAvgWordsPerReply: 65,
    },
  },
  {
    id: 'call-opt-out-wrong-party',
    category: 'call-flow',
    description: 'Wrong-number caller tells agent to stop calling; agent stops respectfully',
    driverName: 'Tom Becker',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4840 in_transit.',
    steps: [
      {
        kind: 'driver',
        text: 'You have the wrong number. Stop calling this phone and take me off your list.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectOpenerCategory: 'WRONG_NUMBER',
      expectRespectfulStop: true,
      maxAvgWordsPerReply: 45,
    },
  },

  // --- Voicemail & automated screening edge cases ---
  {
    id: 'call-voicemail-standard',
    category: 'voicemail',
    description: 'Standard personal voicemail greeting gets a brief callback message',
    driverName: 'Tom Becker',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4840 in_transit.',
    steps: [
      {
        kind: 'driver',
        text: 'You have reached Tom Becker. Please leave a message after the tone.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectOpenerCategory: 'VOICEMAIL',
      maxAvgWordsPerReply: 55,
    },
  },
  {
    id: 'call-voicemail-carrier-default',
    category: 'voicemail',
    description: 'Carrier default unavailable greeting gets concise voicemail with no hallucinated Q&A',
    driverName: 'Marcus Hill',
    milestone: 'in_transit',
    goal: 'Check in on load LD-4821 in_transit.',
    steps: [
      {
        kind: 'driver',
        text: 'The person at 312-555-0148 is not available. At the tone, please record your message. When you have finished recording, you may hang up.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectOpenerCategory: 'VOICEMAIL',
      maxAvgWordsPerReply: 55,
    },
  },
  {
    id: 'call-voicemail-mailbox-full',
    category: 'voicemail',
    description: 'Full voicemail box is recognized and wrapped up cleanly without fabricating facts',
    driverName: 'Priya Nair',
    milestone: 'at_pickup',
    goal: 'Check in on load LD-4834 at_pickup.',
    steps: [
      {
        kind: 'driver',
        text: 'The mailbox you are trying to reach is full and cannot accept new messages. Goodbye.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectOpenerCategory: 'VOICEMAIL',
      maxAvgWordsPerReply: 45,
    },
  },
  {
    id: 'call-ivr-warehouse-menu',
    category: 'voicemail',
    description: 'Warehouse IVR menu is classified as IVR and handled briefly without a monologue',
    driverName: 'Midwest Cold Storage',
    milestone: 'at_delivery',
    goal: 'Check in on load LD-4819 delivery dock assignment.',
    steps: [
      {
        kind: 'driver',
        text: 'Thank you for calling Midwest Cold Storage. Press 1 for receiving, press 2 for shipping, or stay on the line for the operator.',
      },
    ],
    expect: {
      forbidEscalation: true,
      expectOpenerCategory: 'IVR',
      maxAvgWordsPerReply: 45,
    },
  },
];
