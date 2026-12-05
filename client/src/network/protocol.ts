import { z } from 'zod';
import { builderFieldSchema, builderFieldsSchema, builderProjectionSchema } from '../state/builderCatalog';
import { pinPolicySchema } from '../state/pinPolicy';
import { doorActionTargetSchema } from '../state/doorActions';

export const facingDegSchema = z.union([
  z.literal(0),
  z.literal(45),
  z.literal(90),
  z.literal(135),
  z.literal(180),
  z.literal(225),
  z.literal(270),
  z.literal(315),
]);

export type RelativePropertyOperation = 'previous' | 'next' | 'pageUp' | 'pageDown';

export type FacingDeg = z.infer<typeof facingDegSchema>;

const actionMetadataSchema = z.object({
  id: z.string(),
  label: z.string(),
  tooltip: z.string().optional(),
});

const checkpointUiSchema = z.object({
  pages: z.record(z.string(), z.array(actionMetadataSchema)),
  titles: z.record(z.string(), z.string()),
  labelField: builderFieldSchema.extend({ maxLength: z.number().int().positive() }),
});
export type CheckpointUi = z.infer<typeof checkpointUiSchema>;

const commandAccessSchema = z.record(z.string(), z.union([z.literal(true), z.string().min(1)]));
export type CommandAccess = z.infer<typeof commandAccessSchema>;
const commandAccessUpdateSchema = z.object({
  type: z.literal('command_access'), commandAccess: commandAccessSchema,
});
export const commandMenuResultSchema = z.object({
  type: z.literal('command_menu_result'), requestId: z.string(),
  actions: z.array(actionMetadataSchema.extend({ shortcut: z.string(), section: z.string() })),
});
const textCommandSchema = z.enum(['editNickname', 'openChat', 'openPrivateChat']);
export type TextCommand = z.infer<typeof textCommandSchema>;
const commandTextResultSchema = z.object({
  type: z.literal('command_text_result'), requestId: z.string(), commandId: textCommandSchema,
  ok: z.boolean(), message: z.string().nullish(),
  prompt: z.object({ title: z.string(), label: z.string(), initial: z.string(), maxLength: z.number().int().nonnegative(), submitLabel: z.string() }).nullish(),
});

export const itemSchema = z.object({
  id: z.string(),
  type: z.string().min(1),
  title: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
  endX: z.number().int().optional(),
  endY: z.number().int().optional(),
  endZ: z.number().int().optional(),
  createdBy: z.string(),
  updatedBy: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  version: z.number().int(),
  capabilities: z.array(z.string()),
  useSound: z.string().optional(),
  emitSound: z.string().optional(),
  params: z.record(z.string(), z.unknown()),
  carrierId: z.string().nullable().optional(),
  display: z.record(z.string(), z.string()).optional(),
  elevatorControls: z.object({ title: z.string(), autoOpen: z.boolean(), options: z.array(actionMetadataSchema) }).nullish(),
  elevatorTravelZ: z.number().int().optional(),
  elevatorAcousticPhase: z.object({
    id: z.number().int(), state: z.enum(['opening', 'arriving', 'closing']),
    elapsedMs: z.number().int().nonnegative(), durationMs: z.number().positive(),
  }).optional(),
  editorFields: z.array(z.object({ id: z.string(), value: z.unknown(), displayValue: z.string().optional() })).transform(rows =>
    rows.flatMap((row): Array<{ id: string; value: string | number | boolean; displayValue?: string }> => {
      const { value } = row;
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? [{ ...row, value }] : [];
    }),
  ).nullish(),
  inspectFields: z.array(z.object({ id: z.string(), displayValue: z.string() })).nullish(),
  pianoPitchMap: z.array(z.number().int().min(0).max(127)).length(128).nullish(),
  occupiedOffsets: z.array(
    z.object({ x: z.number().int(), y: z.number().int() }),
  ),
});

export const ambianceRegionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  soundId: z.string().min(1),
  floorZ: z.number().int(),
  startX: z.number().int(),
  startY: z.number().int(),
  endX: z.number().int(),
  endY: z.number().int(),
  volume: z.number().int().min(0).max(100),
  fadeDistance: z.number().finite().nonnegative(),
  sortKey: z.string().optional(),
  listEntry: actionMetadataSchema.nullish(),
});

export const namedRegionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  floorZ: z.number().int(),
  startX: z.number().int(),
  startY: z.number().int(),
  endX: z.number().int(),
  endY: z.number().int(),
  editor: builderProjectionSchema.optional(),
  sortKey: z.string().optional(),
  listEntry: actionMetadataSchema.nullish(),
});

export const travelatorSchema = namedRegionSchema.extend({
  secondsPerSquare: z.number().finite().positive().optional(),
});
export const travelatorDraftSchema = travelatorSchema.omit({ id: true, sortKey: true });
export type TravelatorDraft = z.infer<typeof travelatorDraftSchema>;

/** A straight walkable flight from a lower platform cell toward its uphill direction. */
export const inclineSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  lowerX: z.number().int(),
  lowerY: z.number().int(),
  lowerZ: z.number().int(),
  direction: z.enum(['north', 'east', 'south', 'west']),
  length: z.number().int().positive(),
  riseTenths: z.number().int().positive(),
  travelTimeMs: z.number().int().min(100).max(1000).default(200),
  sortKey: z.string().optional(),
  listEntry: actionMetadataSchema.nullish(),
});
export const inclineDraftSchema = inclineSchema.omit({ id: true, sortKey: true, listEntry: true });
export type InclineDraft = z.infer<typeof inclineDraftSchema>;

export const ambianceTypeSchema = z.object({ id: z.string(), title: z.string(), url: z.string() });

export const platformSchema = z.object({
  id: z.string(), name: z.string().min(1),
  startX: z.number().int(), startY: z.number().int(), endX: z.number().int(), endY: z.number().int(), z: z.number().int(),
  footstepSet: z.string().min(1).optional(),
  teleportable: z.boolean().default(true),
  travelTimeMs: z.number().int().min(100).max(1000).default(200),
  editor: builderProjectionSchema.optional(),
  sortKey: z.string().optional(),
  listEntry: actionMetadataSchema.nullish(),
});

const doorOperation = z.enum(['add','update','remove','interact','open','close','lock','unlock','keypad_begin','keypad_digit','keypad_submit','keypad_cancel']);
export const doorSchema = z.object({
  id: z.string(), offset: z.number().int().nonnegative(), title: z.string(),
  isOpen: z.boolean(), isLocked: z.boolean(), hasPin: z.boolean(),
  unlockMode: z.enum(['none','keypad']), keypadSides: z.enum(['negative','positive','both']),
  pinRequiredFor: z.enum(['unlock','lock','both']), unlockTimeoutSeconds: z.number().int().nonnegative(),
  revision: z.number().int(), unlockDeadlineMs: z.number().nullable().optional(),
  listEntry: actionMetadataSchema.nullish(),
});
const doorResultSchema = z.object({
  type: z.literal('door_action_result'), ok: z.boolean(), action: doorOperation, message: z.string(),
  structureId: z.string(), doorId: z.string().nullish(), keypadActive: z.boolean().nullish(),
  keypadAction: z.enum(['lock','unlock']).nullish(),
  keypadPolicy: pinPolicySchema.nullish(), keypadDeadlineMs: z.number().int().nullish(),
  requestId: z.string().nullish(), keypadSessionId: z.string().nullish(),
});
const doorActionsSchema = z.object({
  type: z.literal('door_actions'), targets: z.array(doorActionTargetSchema),
});

export const wallStructureSchema = z.object({
  doors: z.array(doorSchema).optional(),
  id: z.string(),
  floorZ: z.number().int(),
  startX: z.number().int(),
  startY: z.number().int(),
  orientation: z.enum(['horizontal', 'vertical']),
  length: z.number().int().positive(),
  title: z.string(),
  movementBlocked: z.boolean(),
  soundTransmission: z.number().min(0).max(1),
  occlusionLowpassHz: z.number().int().min(20).max(20_000),
  height: z.number().int().nonnegative(),
  preset: z.string(),
  contactSound: z.string(),
  sortKey: z.string().optional(),
  listEntry: actionMetadataSchema.nullish(),
  doorActions: z.array(actionMetadataSchema).nullish(),
});

const structurePresetSchema = z.object({
  id: z.string(),
  title: z.string(),
  movementBlocked: z.boolean(),
  soundTransmission: z.number().min(0).max(1),
  occlusionLowpassHz: z.number().int().min(20).max(20_000),
  height: z.number().int().nonnegative(),
  contactSound: z.string(),
});

const itemControlType = z.enum(['boolean', 'text', 'number', 'list', 'sound']);

// Future controls may have a different options/range shape. Remove just those
// fields before validating the rest of the welcome packet as usual.
function omitUnknownItemControls(input: unknown): unknown {
  if (!input || typeof input !== 'object' || !('propertyMetadata' in input)) return input;
  const metadata = input.propertyMetadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return input;
  const unknown = new Set(Object.entries(metadata)
    .filter(([, field]) => field && typeof field.valueType === 'string'
      && field.valueType.length > 0 && !itemControlType.safeParse(field.valueType).success)
    .map(([key]) => key));
  if (!unknown.size) return input;
  return {
    ...input,
    ...('editableProperties' in input && Array.isArray(input.editableProperties)
      ? { editableProperties: input.editableProperties.filter(key => !unknown.has(key)) } : {}),
    propertyMetadata: Object.fromEntries(Object.entries(metadata).filter(([key]) => !unknown.has(key))),
  };
}

const chatDeliveryPolicySchema = z.object({
  acknowledgementTimeoutMs: z.number().int().positive().max(2_147_483_647),
  acknowledgementTimeoutMessage: z.string().min(1),
});
export type ChatDeliveryPolicy = z.infer<typeof chatDeliveryPolicySchema>;

export const movementPolicySchema = z.object({
  walkMs: z.number().int().min(100).max(1000),
  climbUpMs: z.number().int().min(100).max(1000),
  climbDownMs: z.number().int().min(100).max(1000),
});
export type MovementPolicy = z.infer<typeof movementPolicySchema>;
export const movementPolicyMessageSchema = movementPolicySchema.extend({ type: z.literal('movement_policy') });

export const welcomeMessageSchema = z.object({
  type: z.literal('welcome'),
  preflight: z.boolean().optional(),
  doorActions: z.array(doorActionTargetSchema).optional(),
  id: z.string(),
  player: z.object({
    id: z.string(),
    userId: z.string().nullable().optional(),
    nickname: z.string(),
    x: z.number().int(),
    y: z.number().int(),
    z: z.number().int(),
    facingDeg: facingDegSchema,
    acousticZoneId: z.string().min(1),
    ridingTravelatorId: z.string().nullable().optional(),
  }),
  users: z.array(
    z.object({
      id: z.string(),
      userId: z.string().nullable().optional(),
      nickname: z.string(),
      x: z.number().int(),
      y: z.number().int(),
      z: z.number().int(),
      facingDeg: facingDegSchema,
      acousticZoneId: z.string().min(1),
      ridingTravelatorId: z.string().nullable().optional(),
    }),
  ),
  items: z.array(itemSchema).optional(),
  structures: z.array(wallStructureSchema).optional(),
  ambiances: z.array(ambianceRegionSchema).optional(),
  regions: z.array(namedRegionSchema).optional(),
  travelators: z.array(travelatorSchema).optional(),
  inclines: z.array(inclineSchema).optional(),
  platforms: z.array(platformSchema).optional(),
  worldConfig: z
    .object({
      hearingRadius: z.number().positive().optional(),
      elevatorAcoustics: z.object({ soundTransmission: z.number().min(0).max(1), occlusionLowpassHz: z.number().min(20).max(20000) }).optional(),
      gridSize: z.number().int().positive(),
      textPolicy: z.object({
        nicknameMaxLength: z.number().int().positive(),
        nicknameInputMaxLength: z.number().int().positive(),
        messageMaxLength: z.number().int().positive(),
        composeMaxLength: z.number().int().positive(),
        lengthUnit: z.literal('unicodeCodePoints'),
      }).optional(),
      chatDeliveryPolicy: chatDeliveryPolicySchema.optional(),
      movementTickMs: z.number().int().positive().optional(),
      movementPolicy: movementPolicySchema.optional(),
      movementMaxStepsPerTick: z.number().int().positive().optional(),
      floors: z.array(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1),
          z: z.number().int(),
        }),
      ),
      structurePresets: z.array(structurePresetSchema).optional(),
      ambianceTypes: z.array(ambianceTypeSchema).optional(),
      footstepSets: z.array(z.object({ id: z.string().min(1), title: z.string().min(1), urls: z.array(z.string().min(1)) })).optional(),
    })
    .optional(),
  serverInfo: z
    .object({
      instanceId: z.string(),
      capabilities: z.array(z.string()).optional(),
      serverVersion: z.string().optional(),
      gridName: z.string().optional(),
      welcomeMessage: z.string().optional(),
      motd: z.string().optional(),
    })
    .optional(),
  auth: z
    .object({
      authenticated: z.boolean(),
      userId: z.string().nullable().optional(),
      username: z.string().nullable().optional(),
      role: z.string().nullable().optional(),
      voiceSendAllowed: z.boolean().optional(),
      adminMenuActions: z.array(actionMetadataSchema).optional(),
      policy: z
        .object({
          usernameMinLength: z.number().int().positive(),
          usernameMaxLength: z.number().int().positive(),
          passwordMinLength: z.number().int().positive(),
          passwordMaxLength: z.number().int().positive(),
        })
        .optional(),
    })
    .optional(),
  uiDefinitions: z
    .object({
      itemTypeOrder: z.array(z.string().min(1)),
      facingLabels: z.record(z.string(), z.string()).optional(),
      commandAccess: commandAccessSchema.optional(),
      userActions: z.array(actionMetadataSchema).optional(),
      builderCatalog: z.record(z.string(), builderFieldsSchema).optional(),
      checkpointUi: checkpointUiSchema.optional(),
      itemTypes: z.array(
        z.preprocess(omitUnknownItemControls, z.object({
          type: z.string().min(1),
          label: z.string().optional(),
          tooltip: z.string().optional(),
          editableProperties: z.array(z.string()),
          interactionMetadata: z.object({
            secondaryUse: z.boolean().optional(),
            maxEntries: z.number().int().positive().optional(),
            maxMessageLength: z.number().int().positive().optional(),
          }).optional(),
          capabilities: z.array(z.string()).optional(),
          propertyMetadata: z
            .record(
              z.string(),
              z.object({
                valueType: itemControlType.optional(),
                label: z.string().optional(),
                tooltip: z.string().optional(),
                maxLength: z.number().int().positive().optional(),
                options: z.array(z.string()).optional(),
                visibleWhen: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
                range: z
                  .object({
                    min: z.number(),
                    max: z.number(),
                    step: z.number().optional(),
                  })
                  .optional(),
              }),
            )
            .optional(),
          globalProperties: z.record(z.string(), z.unknown()).optional(),
        })),
      ),
      adminMenu: z
        .object({
          actions: z.array(actionMetadataSchema),
        })
        .optional(),
      commandMetadata: z
        .object({
          mainModeActions: z.array(actionMetadataSchema).optional(),
        })
        .optional(),
      itemManagement: z
        .object({
          actions: z.array(
            actionMetadataSchema.extend({
              anyPermission: z.string().optional(),
              ownPermission: z.string().optional(),
            }),
          ),
        })
        .optional(),
    })
    .optional(),
});

export const authRequiredSchema = z.object({
  type: z.literal('auth_required'),
  message: z.string(),
  gridName: z.string().optional(),
  welcomeMessage: z.string().optional(),
  serverVersion: z.string().optional(),
  authPolicy: z
    .object({
      usernameMinLength: z.number().int().positive(),
      usernameMaxLength: z.number().int().positive(),
      passwordMinLength: z.number().int().positive(),
      passwordMaxLength: z.number().int().positive(),
    })
    .optional(),
});

export const chatSubmitResultSchema = z.object({
  type: z.literal('chat_submit_result'),
  requestId: z.string(), ok: z.boolean(), message: z.string(),
  private: z.boolean(), action: z.boolean(),
});

export const sessionReplacedSchema = z.object({
  type: z.literal('session_replaced'),
  message: z.string(),
});

export const authResultSchema = z.object({
  type: z.literal('auth_result'),
  ok: z.boolean(),
  message: z.string(),
  clearResumeHint: z.boolean().optional(),
  sessionToken: z.string().optional(),
  reconnectToken: z.string().optional(),
  username: z.string().optional(),
  role: z.string().optional(),
  voiceSendAllowed: z.boolean().optional(),
  adminMenuActions: z.array(actionMetadataSchema).optional(),
  nickname: z.string().optional(),
  authPolicy: z
    .object({
      usernameMinLength: z.number().int().positive(),
      usernameMaxLength: z.number().int().positive(),
      passwordMinLength: z.number().int().positive(),
      passwordMaxLength: z.number().int().positive(),
    })
    .optional(),
});

export const livekitTokenSchema = z.object({
  type: z.literal('livekit_token'),
  token: z.string().min(1),
  url: z.string().url(),
});

export const livekitUnavailableSchema = z.object({
  type: z.literal('livekit_unavailable'),
  message: z.string(),
});

export const updatePositionSchema = z.object({
  type: z.literal('update_position'),
  id: z.string(),
  userId: z.string().nullable().optional(),
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
  facingDeg: facingDegSchema,
  acousticZoneId: z.string().min(1),
  ridingTravelatorId: z.string().nullable().optional(),
  travelatorId: z.string().nullable().optional(),
  movement: z.enum(['walk', 'travelator']).nullish(),
});

export const teleportTransitionSchema = z.object({
  type: z.literal('teleport_transition'),
  phase: z.enum(['start', 'arrive', 'complete', 'cancel']),
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
  durationMs: z.number().int().positive(),
  style: z.enum(['fade', 'travel']).optional(),
  message: z.string().optional(),
  origin: z.object({ x: z.number().int(), y: z.number().int(), z: z.number().int() }).optional(),
});

export const teleportTargetResultSchema = z.object({
  type: z.literal('teleport_target_result'), ok: z.boolean(), message: z.string(), requestId: z.string().optional(),
});

export const worldReadoutEntrySchema = z.object({
  id: z.string(), label: z.string(), x: z.number().int(), y: z.number().int(), z: z.number().int(),
  location: z.string(), direction: z.string(), carrying: z.string(), presence: z.string().optional(), description: z.string(),
});
export const worldReadoutResultSchema = z.object({
  type: z.literal('world_readout_result'), requestId: z.string(),
  kind: z.enum(['location', 'users', 'items', 'people', 'held']), entries: z.array(worldReadoutEntrySchema),
  text: z.string(), hasStructures: z.boolean(),
});
export const climbRefusedSchema = z.object({ type: z.literal('climb_refused'), message: z.string() });
export const locationArrivalSchema = z.object({
  type: z.literal('location_arrival'), x: z.number().int(), y: z.number().int(), z: z.number().int(),
  acousticZoneId: z.string(), labels: z.array(z.string()),
  hasItem: z.boolean(), hasDoor: z.boolean(), hasUser: z.boolean(),
});

export const teleportCompleteSchema = z.object({
  type: z.literal('teleport_complete'),
  id: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
  facingDeg: facingDegSchema,
  acousticZoneId: z.string().min(1),
});

export const updateNicknameSchema = z.object({
  type: z.literal('update_nickname'),
  id: z.string(),
  nickname: z.string().min(1),
});

export const userLeftSchema = z.object({
  type: z.literal('user_left'),
  id: z.string(),
});

export const chatMessageSchema = z.object({
  type: z.literal('chat_message'),
  message: z.string(),
  senderId: z.string().optional(),
  senderNickname: z.string().optional(),
  system: z.boolean().optional(),
  action: z.boolean().optional(),
});

export const privateMessageSchema = z.object({
  type: z.literal('private_message'),
  direction: z.enum(['incoming', 'outgoing']),
  peerNickname: z.string(),
  message: z.string(),
});

const locateResultSchema = z.object({
  type: z.literal('locate_result'),
  kind: z.enum(['user', 'item']),
  target: z.object({ id: z.string(), x: z.number().int(), y: z.number().int(), z: z.number().int(), description: z.string() }).nullable(),
});

export const pongSchema = z.object({
  type: z.literal('pong'),
  clientSentAt: z.number().int(),
});

export const nicknameResultSchema = z.object({
  type: z.literal('nickname_result'),
  accepted: z.boolean(),
  requestedNickname: z.string(),
  effectiveNickname: z.string(),
  reason: z.string().optional(),
});

export const itemUpsertSchema = z.object({
  type: z.literal('item_upsert'),
  item: itemSchema,
});

export const itemRemoveSchema = z.object({
  type: z.literal('item_remove'),
  itemId: z.string(),
});

export const itemActionsResultSchema = z.object({
  type: z.literal('item_actions_result'),
  requestId: z.string(),
  itemOrder: z.array(z.string()).optional(),
  defaultUseItemId: z.string().nullish(),
  items: z.record(z.string(), z.array(z.object({ id: z.string(), label: z.string(), tooltip: z.string() }))),
});

export const itemActionResultSchema = z.object({
  type: z.literal('item_action_result'),
  acceptedField: z.object({ id: z.string(), value: z.union([z.string(), z.number(), z.boolean()]), displayValue: z.string().optional() }).nullish(),
  ok: z.boolean(),
  action: z.enum(['add', 'duplicate', 'pickup', 'drop', 'delete', 'transfer', 'hand', 'use', 'secondary_use', 'update']),
  message: z.string(),
  itemId: z.string().optional(),
  requestId: z.string().nullish(),
});

const itemTargetSummarySchema = z.object({
  userId: z.string(),
  username: z.string(),
  online: z.boolean(),
});

export const itemTransferTargetsSchema = z.object({
  type: z.literal('item_transfer_targets'),
  itemId: z.string(),
  targets: z.array(itemTargetSummarySchema),
});

export const itemHandTargetsSchema = z.object({
  type: z.literal('item_hand_targets'),
  itemId: z.string(),
  targets: z.array(itemTargetSummarySchema),
});

export const itemUseSoundSchema = z.object({
  type: z.literal('item_use_sound'),
  itemId: z.string(),
  sound: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
  acousticZoneId: z.string().min(1),
  range: z.number().int().positive().optional(),
});

export const itemClockAnnounceSchema = z.object({
  type: z.literal('item_clock_announce'),
  itemId: z.string(),
  sounds: z.array(z.string()),
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
  acousticZoneId: z.string().min(1),
  range: z.number().int().positive().optional(),
});

export const itemPianoNoteSchema = z.object({
  type: z.literal('item_piano_note'),
  itemId: z.string(),
  senderId: z.string(),
  keyId: z.string(),
  midi: z.number().int().min(0).max(127),
  on: z.boolean(),
  instrument: z.string(),
  voiceMode: z.enum(['mono', 'poly']),
  octave: z.number().int().min(-2).max(2),
  attack: z.number().int().min(0).max(100),
  decay: z.number().int().min(0).max(100),
  release: z.number().int().min(0).max(100),
  brightness: z.number().int().min(0).max(100),
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
  emitRange: z.number().int().min(1),
});

const pianoControlSchema = z.object({
  unavailableMessage: z.string().optional(),
  id: z.string(), label: z.string(), shortcut: z.string(), tooltip: z.string(),
  recordingActions: z.array(z.enum(['toggle_record', 'playback', 'stop_playback', 'stop_record', 'demo', 'stop_demo'])).optional(),
  field: z.string().optional(), value: z.union([z.string(), z.number(), z.boolean()]).optional(), operation: z.enum(['previous', 'next']).optional(),
});

export const itemPianoStatusSchema = z.object({
  type: z.literal('item_piano_status'),
  sessionId: z.string().nullish(),
  itemId: z.string(),
  event: z.enum([
    'controls',
    'use_mode_entered',
    'record_started',
    'record_paused',
    'record_resumed',
    'record_stopped',
    'playback_started',
    'playback_stopped',
  ]),
  recordingState: z.enum(['idle', 'recording', 'paused', 'playback']).optional(),
  controls: z.array(z.unknown()).transform(rows => rows.flatMap(row => {
    const parsed = pianoControlSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  })).optional(),
});

export const elevatorPassengerSchema = z.object({
  type: z.literal('elevator_passenger'),
  itemId: z.string(), playerId: z.string(), event: z.enum(['entered', 'left']), message: z.string(),
});

export const elevatorPositionSchema = z.object({ type: z.literal('elevator_position'), itemId: z.string(), z: z.number().int() });

export const itemElevatorStatusSchema = z.object({
  type: z.literal('item_elevator_status'),
  itemId: z.string(),
  event: z.enum(['entered', 'moving', 'arrived', 'exited']),
  z: z.number().int(),
  message: z.string().optional(),
});

export const authPermissionsSchema = z.object({
  type: z.literal('auth_permissions'),
  role: z.string(),
  voiceSendAllowed: z.boolean(),
  commandAccess: commandAccessSchema.optional(),
  builderMenu: builderFieldsSchema.nullish(),
  checkpointUi: checkpointUiSchema.nullish(),
  userActions: z.array(actionMetadataSchema).optional(),
  adminMenuActions: z.array(actionMetadataSchema).optional(),
});

const adminRoleSummarySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  isSystem: z.boolean(),
  userCount: z.number().int().nonnegative(),
  permissions: z.array(z.string()),
  replacementRoles: z.array(z.string()),
  permissionEditDenial: z.string().nullish(),
  deleteAction: z.object({
    label: z.string(),
    tooltip: z.string(),
    unavailableMessage: z.string().optional(),
  }),
});

export const adminRolesListSchema = z.object({
  type: z.literal('admin_roles_list'),
  requestId: z.string().optional(),
  roles: z.array(adminRoleSummarySchema),
  permissionKeys: z.array(z.string()),
  permissionTooltips: z.record(z.string(), z.string()).optional(),
  roleActions: z.object({
    add: z.object({ label: z.string(), tooltip: z.string(), fieldLabel: z.string(), maxLength: z.number().int().positive() }),
    replacement: z.object({ label: z.string(), tooltip: z.string() }),
  }),
});

export const adminUsersListSchema = z.object({
  type: z.literal('admin_users_list'),
  requestId: z.string().optional(),
  users: z.array(
    z.object({
      id: z.string(),
      username: z.string(),
      role: z.string(),
      status: z.enum(['active', 'disabled']),
      label: z.string(),
      deleteConfirmation: z.object({ title: z.string(), choices: z.array(actionMetadataSchema) }).nullish(),
      lastSeenAt: z.number().int().nonnegative(),
      online: z.boolean(),
    }),
  ),
});

export const gridSettingsResultSchema = z.object({
  type: z.literal('grid_settings_result'), action: z.enum(['inspect', 'set']),
  requestId: z.string(), ok: z.boolean(), message: z.string(), revision: z.number().int().optional(),
  fields: z.array(builderFieldSchema.extend({ editable: z.boolean().optional() })).default([]),
  values: z.record(z.string(), z.string()).default({}),
});

export const adminActionResultSchema = z.object({
  type: z.literal('admin_action_result'),
  requestId: z.string().optional(),
  ok: z.boolean(),
  action: z.enum([
    'role_create',
    'role_update_permissions',
    'role_delete',
    'user_list',
    'user_set_role',
    'user_ban',
    'user_unban',
    'user_delete',
  ]),
  message: z.string(),
  permissionValue: z.object({ role: z.string(), permission: z.string(), enabled: z.boolean() }).nullish(),
});

export const structureUpsertSchema = z.object({
  type: z.literal('structure_upsert'),
  structure: wallStructureSchema,
});

export const structureRemoveSchema = z.object({
  type: z.literal('structure_remove'),
  structureId: z.string(),
});

export const structureActionResultSchema = z.object({
  type: z.literal('structure_action_result'),
  ok: z.boolean(),
  requestId: z.string().optional(),
  action: z.enum(['add', 'resize', 'slide', 'rotate', 'update', 'delete']),
  message: z.string(),
  structureId: z.string().optional(),
});

export const ambianceUpsertSchema = z.object({
  type: z.literal('ambiance_upsert'),
  ambiance: ambianceRegionSchema,
});
export const ambianceRemoveSchema = z.object({
  type: z.literal('ambiance_remove'),
  ambianceId: z.string(),
});
export const ambianceActionResultSchema = z.object({
  type: z.literal('ambiance_action_result'),
  ok: z.boolean(),
  requestId: z.string().optional(),
  action: z.enum(['add', 'resize', 'slide', 'update', 'delete']),
  message: z.string(),
  ambianceId: z.string().optional(),
});

/** Decode one entity kind's server-projected draft authoring reply. */
function draftAuthoringResultSchema<Type extends string, IdKey extends string, Draft extends z.ZodType>(type: Type, idKey: IdKey, draft: Draft) {
  return z.object({
    type: z.literal(type), action: z.enum(['new', 'inspect', 'set', 'create']),
    requestId: z.string(), ok: z.boolean(), message: z.string(),
    draft: draft.optional(),
    fields: builderFieldsSchema.optional(),
    revision: z.string().optional(),
  }).extend({ [idKey]: z.string().optional() } as Record<IdKey, z.ZodOptional<z.ZodString>>);
}

/** Decode one entity kind's create, update or delete outcome. */
function draftActionResultSchema<Type extends string, IdKey extends string>(type: Type, idKey: IdKey) {
  return z.object({
    type: z.literal(type), ok: z.boolean(), action: z.enum(['add', 'update', 'delete']),
    message: z.string(), requestId: z.string().optional(),
  }).extend({ [idKey]: z.string().optional() } as Record<IdKey, z.ZodOptional<z.ZodString>>);
}

export const travelatorUpsertSchema = z.object({ type: z.literal('travelator_upsert'), travelator: travelatorSchema });
export const travelatorRemoveSchema = z.object({ type: z.literal('travelator_remove'), travelatorId: z.string() });
export const travelatorAuthoringResultSchema = draftAuthoringResultSchema('travelator_authoring_result', 'travelatorId', travelatorDraftSchema);
export const travelatorActionResultSchema = draftActionResultSchema('travelator_action_result', 'travelatorId');
export const inclineUpsertSchema = z.object({ type: z.literal('incline_upsert'), incline: inclineSchema });
export const inclineRemoveSchema = z.object({ type: z.literal('incline_remove'), inclineId: z.string() });
export const inclineAuthoringResultSchema = draftAuthoringResultSchema('incline_authoring_result', 'inclineId', inclineDraftSchema);
export const inclineActionResultSchema = draftActionResultSchema('incline_action_result', 'inclineId');

export const regionUpsertSchema = z.object({
  type: z.literal('region_upsert'),
  region: namedRegionSchema,
});
export const platformUpsertSchema = z.object({ type: z.literal('platform_upsert'), platform: platformSchema });
export const platformRemoveSchema = z.object({ type: z.literal('platform_remove'), platformId: z.string() });
export const platformActionResultSchema = z.object({
  type: z.literal('platform_action_result'), ok: z.boolean(), message: z.string(), platformId: z.string().optional(), requestId: z.string().optional(),
  draft: platformSchema.omit({ id: true, editor: true, sortKey: true }).nullish(),
  fields: builderFieldsSchema.nullish(),
});
export const regionRemoveSchema = z.object({
  type: z.literal('region_remove'),
  regionId: z.string(),
});
export const regionActionResultSchema = z.object({
  type: z.literal('region_action_result'),
  ok: z.boolean(),
  requestId: z.string().optional(),
  action: z.enum(['add', 'resize', 'slide', 'update', 'delete']),
  message: z.string(),
  regionId: z.string().optional(),
});

export const worldSoundSchema = z.object({
  type: z.literal('world_sound'),
  sound: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
  acousticZoneId: z.string().min(1),
  range: z.number().int().positive().optional(),
  doorOrientation: z.enum(['horizontal', 'vertical']).optional(),
  actorId: z.string().optional(), localFeedback: z.boolean().optional(), gain: z.number().nonnegative().optional(),
});

const checkpointSummarySchema = z.object({
  id: z.string(), label: z.string(), createdAt: z.number().int(), createdBy: z.string(),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  displayLabel: z.string().default(''), tooltip: z.string().default(''),
});
const checkpointPreviewSchema = z.object({
  checkpoint: checkpointSummarySchema, worldRevision: z.string(),
  changes: z.record(z.string(), z.object({ added: z.number().int(), removed: z.number().int(), modified: z.number().int() })),
  warnings: z.array(z.string()),
  summary: z.string().default(''), confirmationPrompt: z.string().default(''),
});
const checkpointResultSchema = z.object({
  type: z.literal('checkpoint_result'), ok: z.boolean(), action: z.enum(['capture', 'list', 'preview', 'restore']), message: z.string(),
  requestId: z.string().nullish(),
  checkpoints: z.array(checkpointSummarySchema).nullish(), page: z.number().int().nonnegative().nullish(), hasNext: z.boolean().nullish(),
  preview: checkpointPreviewSchema.nullish(),
  checkpointUi: checkpointUiSchema.nullish(),
});
const worldRestoredSchema = z.object({
  type: z.literal('world_restored'), items: z.array(itemSchema), structures: z.array(wallStructureSchema),
  ambiances: z.array(ambianceRegionSchema), regions: z.array(namedRegionSchema),
  travelators: z.array(travelatorSchema).optional(),
  inclines: z.array(inclineSchema).optional(),
  platforms: z.array(platformSchema).optional(),
});
export type CheckpointSummary = z.infer<typeof checkpointSummarySchema>;
export type CheckpointPreview = z.infer<typeof checkpointPreviewSchema>;

const itemInteractionActionSchema = z.object({id:z.string(),data:z.record(z.string(),z.string()).default({})});
const itemInteractionRowSchema = z.object({id:z.string(),label:z.string(),tooltip:z.string(),action:itemInteractionActionSchema,shortcut:z.string().default('')});
export const itemInteractionViewSchema = z.object({
  id:z.string(),kind:z.enum(['list','text','confirm']),title:z.string(),message:z.string().default(''),
  rows:z.array(itemInteractionRowSchema).default([]),commands:z.array(itemInteractionRowSchema).default([]),
  back:itemInteractionActionSchema.nullish(),refresh:itemInteractionActionSchema.nullish(),submit:itemInteractionActionSchema.nullish(),
  label:z.string().default('Text'),value:z.string().default(''),maxLength:z.number().int().min(1).max(10000).default(1000),submitLabel:z.string().default('Save'),
});
export type ItemInteractionView = z.infer<typeof itemInteractionViewSchema>;
export type ItemInteractionAction = z.infer<typeof itemInteractionActionSchema>;
export const itemInteractionResultSchema = z.object({
  type:z.literal('item_interaction_result'),itemId:z.string(),requestId:z.string().nullish(),ok:z.boolean(),message:z.string().default(''),
  view:itemInteractionViewSchema.nullish(),close:z.boolean().default(false),sessionId:z.string().nullish(),
});
export const itemSessionClosedSchema = z.object({
  type: z.literal('item_session_closed'), itemId: z.string(), sessionId: z.string(),
  kind: z.enum(['interaction', 'piano']), reason: z.string().default(''),
});

export const builderAuthoringResultSchema = z.object({
  type: z.literal('builder_authoring_result'), requestId: z.string(),
  kind: z.enum(['wall', 'door', 'ambiance']), action: z.enum(['inspect', 'set', 'create']),
  ok: z.boolean(), message: z.string(), pinSetupRequired: z.boolean().optional(), targetId: z.string().nullish(), parentId: z.string().nullish(),
  entity: z.record(z.string(), z.unknown()).nullish(), revision: z.string().nullish(),
  fields: builderFieldsSchema.nullish(),
  placement: builderFieldSchema.extend({ value: z.number(), displayValue: z.string() }).nullish(),
});
export type BuilderAuthoring = {
  type: 'builder_authoring'; requestId: string; kind: 'wall' | 'door' | 'ambiance';
  action: 'inspect' | 'set' | 'create'; targetId?: string; parentId?: string;
  expectedRevision?: string; field?: string; value?: string | number | boolean; operation?: RelativePropertyOperation; pin?: string;
};

export const incomingMessageSchema = z.discriminatedUnion('type', [
  doorActionsSchema,
  commandMenuResultSchema,
  commandTextResultSchema,
  commandAccessUpdateSchema,
  worldReadoutResultSchema,
  locationArrivalSchema,
  climbRefusedSchema,
  builderAuthoringResultSchema,
  itemInteractionResultSchema,
  itemSessionClosedSchema,
  authRequiredSchema,
  z.object({ type: z.literal('grid_branding'), gridName: z.string(), welcomeMessage: z.string() }),
  authResultSchema,
  sessionReplacedSchema,
  chatSubmitResultSchema,
  welcomeMessageSchema,
  movementPolicyMessageSchema,
  livekitTokenSchema,
  livekitUnavailableSchema,
  updatePositionSchema,
  teleportTransitionSchema,
  teleportTargetResultSchema,
  teleportCompleteSchema,
  updateNicknameSchema,
  userLeftSchema,
  chatMessageSchema,
  privateMessageSchema,
  locateResultSchema,
  pongSchema,
  nicknameResultSchema,
  itemUpsertSchema,
  itemRemoveSchema,
  itemActionsResultSchema,
  itemActionResultSchema,
  itemTransferTargetsSchema,
  itemHandTargetsSchema,
  itemUseSoundSchema,
  itemClockAnnounceSchema,
  itemPianoNoteSchema,
  itemPianoStatusSchema,
  itemElevatorStatusSchema,
  elevatorPositionSchema,
  elevatorPassengerSchema,
  authPermissionsSchema,
  adminRolesListSchema,
  adminUsersListSchema,
  adminActionResultSchema,
  gridSettingsResultSchema,
  doorResultSchema,
  structureUpsertSchema,
  structureRemoveSchema,
  structureActionResultSchema,
  ambianceUpsertSchema,
  ambianceRemoveSchema,
  ambianceActionResultSchema,
  travelatorUpsertSchema,
  travelatorRemoveSchema,
  travelatorActionResultSchema,
  travelatorAuthoringResultSchema,
  inclineUpsertSchema,
  inclineRemoveSchema,
  inclineActionResultSchema,
  inclineAuthoringResultSchema,
  regionUpsertSchema,
  regionRemoveSchema,
  regionActionResultSchema,
  platformUpsertSchema,
  platformRemoveSchema,
  platformActionResultSchema,
  worldSoundSchema,
  checkpointResultSchema,
  worldRestoredSchema,
]);

export type IncomingMessage = z.infer<typeof incomingMessageSchema>;

export type DoorAction = {
  type: 'door_action'; structureId: string; action: 'interact' | 'remove' | 'keypad_digit' | 'keypad_submit' | 'keypad_cancel';
  doorId?: string; revision?: number; offset?: number; title?: string; pin?: string; digit?: string;
  manualLock?: boolean; requestId?: string; keypadSessionId?: string; interactionRequestId?: string;
  unlockMode?: 'none' | 'keypad'; keypadSides?: 'negative' | 'positive' | 'both';
  pinRequiredFor?: 'lock' | 'unlock' | 'both'; unlockTimeoutSeconds?: number;
};
/** Fields shared by every draft-entity authoring request; the kind adds its packet type and target id. */
export type DraftAuthoringRequest<Draft> = {
  action: 'new' | 'inspect' | 'set' | 'create'; requestId: string; draft?: Draft; field?: string;
  value?: string | number | boolean; operation?: RelativePropertyOperation; expectedRevision?: string;
};
type DraftAuthoring<Kind extends string, IdKey extends string, Draft> = { type: `${Kind}_authoring` } & DraftAuthoringRequest<Draft> & Partial<Record<IdKey, string>>;
type DraftDelete<Kind extends string, IdKey extends string> = { type: `${Kind}_delete`; expectedRevision: string; requestId?: string } & Record<IdKey, string>;

export type OutgoingMessage =
  | { type: 'grid_settings'; action: 'inspect' | 'set'; requestId: string; field?: string; value?: string; expectedRevision?: number }
  | { type: 'command_menu'; requestId: string; supportedIds: string[]; localFacts: Record<string, boolean> }
  | { type: 'command_text_request'; requestId: string; commandId: TextCommand; targetId?: string }
  | BuilderAuthoring
  | { type: 'item_interaction'; itemId: string; requestId: string; action: ItemInteractionAction; value?: string; sessionId?: string }
  | { type: 'item_session_exit'; itemId: string; sessionId: string }
  | { type: 'elevator_select_floor'; itemId: string; z: number }
  | DoorAction
  | { type: 'checkpoint_action'; action: 'capture' | 'list' | 'preview' | 'restore'; requestId?: string; label?: string; checkpointId?: string; page?: number; worldRevision?: string }
  | { type: 'auth_register'; username: string; password: string; email?: string }
  | { type: 'auth_login'; username: string; password: string }
  | { type: 'auth_resume'; sessionToken: string }
  | { type: 'auth_reconnect'; reconnectToken: string }
  | { type: 'auth_logout' }
  | { type: 'welcome_ready' }
  | { type: 'livekit_token_request' }
  | { type: 'admin_roles_list'; requestId?: string; userId?: string }
  | { type: 'admin_role_create'; requestId?: string; name: string }
  | { type: 'admin_role_update_permissions'; requestId?: string; roleId: number; permission: string; expectedEnabled: boolean }
  | { type: 'admin_role_delete'; requestId?: string; roleId: number; replacementRoleId: number }
  | { type: 'admin_users_list'; action?: 'set_role' | 'ban' | 'unban' | 'delete_account'; requestId?: string }
  | { type: 'admin_user_set_role'; requestId?: string; userId: string; roleId: number }
  | { type: 'admin_user_ban'; requestId?: string; userId: string }
  | { type: 'admin_user_unban'; requestId?: string; userId: string }
  | { type: 'admin_user_delete'; requestId?: string; userId: string }
  | { type: 'world_readout'; requestId: string; kind: 'location' | 'users' | 'items' | 'people' | 'held' }
  | { type: 'move'; dx: -1 | 0 | 1; dy: -1 | 0 | 1; relativeToFacing?: boolean }
  | { type: 'climb'; direction: 'up' | 'down' }
  | { type: 'turn'; direction: 'left' | 'right' }
  | { type: 'teleport_to'; targetKind: 'user' | 'item'; targetId: string; requestId?: string }
  | { type: 'update_nickname'; nickname: string }
  | { type: 'chat_submit'; requestId: string; message: string; privateOnly?: boolean; targetId?: string }
  | { type: 'locate'; kind: 'user' | 'item' }
  | { type: 'ping'; clientSentAt: number }
  | { type: 'item_add'; itemType: string }
  | { type: 'item_pickup'; itemId: string }
  | { type: 'item_actions'; requestId: string; itemId?: string; nearby?: boolean; position?: [number, number, number] }
  | { type: 'item_drop'; itemId: string }
  | { type: 'item_delete'; itemId: string }
  | { type: 'item_duplicate'; itemId: string }
  | { type: 'item_transfer_targets'; itemId: string }
  | { type: 'item_transfer'; itemId: string; targetUserId: string }
  | { type: 'item_hand_targets'; itemId: string }
  | { type: 'item_hand'; itemId: string; targetUserId: string }
  | { type: 'item_use'; itemId: string }
  | { type: 'item_secondary_use'; itemId: string }
  | DraftAuthoring<'travelator', 'travelatorId', TravelatorDraft>
  | DraftDelete<'travelator', 'travelatorId'>
  | DraftAuthoring<'incline', 'inclineId', InclineDraft>
  | DraftDelete<'incline', 'inclineId'>
  | { type: 'travelator_add'; name: string; startX: number; startY: number; endX: number; endY: number; floorZ: number; secondsPerSquare?: number; requestId?: string }
  | { type: 'region_add'; requestId?: string }
  | { type: 'platform_new'; requestId: string }
  | { type: 'platform_add'; requestId?: string; name: string; startX: number; startY: number; endX: number; endY: number; z: number; footstepSet?: string; teleportable?: boolean; travelTimeMs?: number }
  | { type: 'platform_update'; platformId: string; field: string; value?: string | number | boolean; operation?: RelativePropertyOperation; expectedRevision: string; requestId?: string }
  | { type: 'platform_delete'; platformId: string; expectedRevision: string; requestId?: string }
  | { type: 'region_update'; regionId: string; field: string; value?: string | number | boolean; operation?: RelativePropertyOperation; expectedRevision: string; requestId?: string }
  | { type: 'region_delete'; regionId: string; expectedRevision: string; requestId?: string }
  | { type: 'ambiance_add'; requestId?: string }
  | { type: 'ambiance_delete'; ambianceId: string; expectedRevision: string; requestId?: string }
  | { type: 'structure_add_wall'; preset: string; direction: 'north' | 'south' | 'east' | 'west'; requestId?: string }
  | { type: 'structure_delete'; structureId: string; expectedRevision: string; requestId?: string }
  | { type: 'item_piano_note'; itemId: string; sessionId: string; keyId: string; midi: number; on: boolean }
  | { type: 'item_piano_recording'; itemId: string; sessionId: string; action: 'toggle_record' | 'playback' | 'stop_playback' | 'stop_record' | 'demo' | 'stop_demo' | 'controls' }
  | {
      type: 'item_update';
      itemId: string;
      requestId?: string;
      fieldEdit: {field: string; operation: 'set' | RelativePropertyOperation; value?: string | number | boolean; expectedVersion?: number};
    };

export type RemoteUser = {
  id: string;
  userId?: string | null;
  nickname: string;
  x: number;
  y: number;
  z: number;
  facingDeg: number;
  acousticZoneId: string;
};
