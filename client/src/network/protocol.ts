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

const commandAccessSchema = z.record(z.string(), z.union([z.literal(true), z.string().min(1)]));
export type CommandAccess = z.infer<typeof commandAccessSchema>;
const commandAccessUpdateSchema = z.object({
  type: z.literal('command_access'), commandAccess: commandAccessSchema,
});
export const commandMenuResultSchema = z.object({
  type: z.literal('command_menu_result'), requestId: z.string(),
  actions: z.array(actionMetadataSchema.extend({ shortcut: z.string(), section: z.string() })),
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
  elevatorAcousticPhase: z.object({
    id: z.number().int(), state: z.enum(['opening', 'arriving', 'closing']),
    elapsedMs: z.number().int().nonnegative(), durationMs: z.number().positive(),
  }).optional(),
  editorFields: z.array(z.object({ id: z.string(), value: z.unknown() })).transform(rows =>
    rows.flatMap(({ id, value }) => (
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? [{ id, value }] : []
    )),
  ).nullish(),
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
});

export const travelatorSchema = namedRegionSchema.extend({
  secondsPerSquare: z.number().finite().positive().optional(),
});

export const ambianceTypeSchema = z.object({ id: z.string(), title: z.string(), url: z.string() });

export const platformSchema = z.object({
  id: z.string(), name: z.string().min(1),
  startX: z.number().int(), startY: z.number().int(), endX: z.number().int(), endY: z.number().int(), z: z.number().int(),
  footstepSet: z.string().min(1).optional(),
  teleportable: z.boolean().default(true),
  editor: builderProjectionSchema.optional(),
  sortKey: z.string().optional(),
});

const doorOperation = z.enum(['add','update','remove','interact','open','close','lock','unlock','keypad_begin','keypad_digit','keypad_cancel']);
export const doorSchema = z.object({
  id: z.string(), offset: z.number().int().nonnegative(), title: z.string(),
  isOpen: z.boolean(), isLocked: z.boolean(), hasPin: z.boolean(),
  unlockMode: z.enum(['none','keypad']), keypadSides: z.enum(['negative','positive','both']),
  pinRequiredFor: z.enum(['unlock','lock','both']), unlockTimeoutSeconds: z.number().int().nonnegative(),
  revision: z.number().int(), unlockDeadlineMs: z.number().nullable().optional(),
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

export const welcomeMessageSchema = z.object({
  type: z.literal('welcome'),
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
  platforms: z.array(platformSchema).optional(),
  worldConfig: z
    .object({
      hearingRadius: z.number().positive().optional(),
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
      releaseVersion: z.string().optional(),
      serverVersion: z.string().optional(),
      expectedClientRevision: z.string().optional(),
      gridName: z.string().optional(),
      welcomeMessage: z.string().optional(),
    })
    .optional(),
  auth: z
    .object({
      authenticated: z.boolean(),
      userId: z.string().nullable().optional(),
      username: z.string().nullable().optional(),
      role: z.string().nullable().optional(),
      permissions: z.array(z.string()).optional(),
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
      commandAccess: commandAccessSchema.optional(),
      userActions: z.array(actionMetadataSchema).optional(),
      builderCatalog: z.record(z.string(), builderFieldsSchema).optional(),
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
  releaseVersion: z.string().optional(),
  expectedClientRevision: z.string().optional(),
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
  username: z.string().optional(),
  role: z.string().optional(),
  permissions: z.array(z.string()).optional(),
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
  location: z.string(), direction: z.string(), carrying: z.string(), description: z.string(),
});
export const worldReadoutResultSchema = z.object({
  type: z.literal('world_readout_result'), requestId: z.string(),
  kind: z.enum(['location', 'users', 'items', 'people', 'held']), entries: z.array(worldReadoutEntrySchema),
  text: z.string(), hasStructures: z.boolean(),
});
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

export const privateRecipientResultSchema = z.object({
  type: z.literal('private_recipient_result'),
  requestId: z.string(),
  targetId: z.string().optional(),
  peerNickname: z.string().optional(),
  error: z.string().optional(),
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
  permissions: z.array(z.string()),
  commandAccess: commandAccessSchema.optional(),
  builderMenu: builderFieldsSchema.nullish(),
  userActions: z.array(actionMetadataSchema).optional(),
  adminMenuActions: z.array(actionMetadataSchema).optional(),
});

const adminRoleSummarySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  isSystem: z.boolean(),
  userCount: z.number().int().nonnegative(),
  permissions: z.array(z.string()),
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
    add: z.object({ label: z.string(), tooltip: z.string() }),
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
      lastSeenAt: z.number().int().nonnegative(),
      online: z.boolean(),
    }),
  ),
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

export const travelatorUpsertSchema = z.object({ type: z.literal('travelator_upsert'), travelator: travelatorSchema });
export const travelatorRemoveSchema = z.object({ type: z.literal('travelator_remove'), travelatorId: z.string() });
export const travelatorAuthoringResultSchema = z.object({
  type: z.literal('travelator_authoring_result'), action: z.enum(['new', 'inspect', 'set', 'create']),
  requestId: z.string(), ok: z.boolean(), message: z.string(), travelatorId: z.string().optional(),
  draft: travelatorSchema.omit({ id: true, sortKey: true }).optional(),
  fields: builderFieldsSchema.optional(),
  revision: z.string().optional(),
});
export const travelatorActionResultSchema = z.object({
  type: z.literal('travelator_action_result'), ok: z.boolean(), action: z.enum(['add', 'update', 'delete']),
  message: z.string(), travelatorId: z.string().optional(), requestId: z.string().optional(),
});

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
});

const checkpointSummarySchema = z.object({
  id: z.string(), label: z.string(), createdAt: z.number().int(), createdBy: z.string(),
  counts: z.record(z.string(), z.number().int().nonnegative()),
});
const checkpointPreviewSchema = z.object({
  checkpoint: checkpointSummarySchema, worldRevision: z.string(),
  changes: z.record(z.string(), z.object({ added: z.number().int(), removed: z.number().int(), modified: z.number().int() })),
  warnings: z.array(z.string()),
});
const checkpointResultSchema = z.object({
  type: z.literal('checkpoint_result'), ok: z.boolean(), action: z.enum(['capture', 'list', 'preview', 'restore']), message: z.string(),
  requestId: z.string().nullish(),
  checkpoints: z.array(checkpointSummarySchema).nullish(), page: z.number().int().nonnegative().nullish(), hasNext: z.boolean().nullish(),
  preview: checkpointPreviewSchema.nullish(),
});
const worldRestoredSchema = z.object({
  type: z.literal('world_restored'), items: z.array(itemSchema), structures: z.array(wallStructureSchema),
  ambiances: z.array(ambianceRegionSchema), regions: z.array(namedRegionSchema),
  travelators: z.array(travelatorSchema).optional(),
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
  commandAccessUpdateSchema,
  worldReadoutResultSchema,
  locationArrivalSchema,
  builderAuthoringResultSchema,
  itemInteractionResultSchema,
  itemSessionClosedSchema,
  authRequiredSchema,
  authResultSchema,
  sessionReplacedSchema,
  chatSubmitResultSchema,
  welcomeMessageSchema,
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
  privateRecipientResultSchema,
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
  elevatorPassengerSchema,
  authPermissionsSchema,
  adminRolesListSchema,
  adminUsersListSchema,
  adminActionResultSchema,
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
  type: 'door_action'; structureId: string; action: z.infer<typeof doorOperation>;
  doorId?: string; revision?: number; offset?: number; title?: string; pin?: string; digit?: string;
  manualLock?: boolean; requestId?: string; keypadSessionId?: string;
  unlockMode?: 'none' | 'keypad'; keypadSides?: 'negative' | 'positive' | 'both';
  pinRequiredFor?: 'lock' | 'unlock' | 'both'; unlockTimeoutSeconds?: number;
};
export type OutgoingMessage =
  | { type: 'command_menu'; requestId: string; supportedIds: string[]; localFacts: Record<string, boolean> }
  | BuilderAuthoring
  | { type: 'item_interaction'; itemId: string; requestId: string; action: ItemInteractionAction; value?: string; sessionId?: string }
  | { type: 'item_session_exit'; itemId: string; sessionId: string }
  | { type: 'elevator_select_floor'; itemId: string; z: number }
  | DoorAction
  | { type: 'checkpoint_action'; action: 'capture' | 'list' | 'preview' | 'restore'; requestId?: string; label?: string; checkpointId?: string; page?: number; worldRevision?: string }
  | { type: 'auth_register'; username: string; password: string; email?: string }
  | { type: 'auth_login'; username: string; password: string }
  | { type: 'auth_resume'; sessionToken: string }
  | { type: 'auth_logout' }
  | { type: 'welcome_ready' }
  | { type: 'livekit_token_request' }
  | { type: 'admin_roles_list'; requestId?: string }
  | { type: 'admin_role_create'; name: string }
  | { type: 'admin_role_update_permissions'; role: string; permission: string; enabled: boolean }
  | { type: 'admin_role_delete'; role: string; replacementRole: string }
  | { type: 'admin_users_list'; action?: 'set_role' | 'ban' | 'unban' | 'delete_account'; requestId?: string }
  | { type: 'admin_user_set_role'; username: string; role: string }
  | { type: 'admin_user_ban'; username: string }
  | { type: 'admin_user_unban'; username: string }
  | { type: 'admin_user_delete'; username: string }
  | { type: 'world_readout'; requestId: string; kind: 'location' | 'users' | 'items' | 'people' | 'held' }
  | { type: 'move'; dx: -1 | 0 | 1; dy: -1 | 0 | 1; relativeToFacing?: boolean }
  | { type: 'update_position'; x: number; y: number; z: number }
  | { type: 'update_facing'; facingDeg: FacingDeg }
  | { type: 'turn'; direction: 'left' | 'right' }
  | { type: 'teleport_to'; targetKind: 'user' | 'item'; targetId: string; requestId?: string }
  | { type: 'update_nickname'; nickname: string }
  | { type: 'chat_submit'; requestId: string; message: string; privateOnly?: boolean; targetId?: string }
  | { type: 'chat_message'; message: string }
  | { type: 'private_message'; targetId: string; message: string }
  | { type: 'private_recipient_lookup'; requestId: string; nickname: string }
  | { type: 'locate'; kind: 'user' | 'item' }
  | { type: 'ping'; clientSentAt: number }
  | { type: 'item_add'; itemType: string }
  | { type: 'item_pickup'; itemId: string }
  | { type: 'item_actions'; requestId: string; itemId?: string; nearby?: boolean }
  | { type: 'item_drop'; itemId: string }
  | { type: 'item_delete'; itemId: string }
  | { type: 'item_duplicate'; itemId: string }
  | { type: 'item_transfer_targets'; itemId: string }
  | { type: 'item_transfer'; itemId: string; targetUserId: string }
  | { type: 'item_hand_targets'; itemId: string }
  | { type: 'item_hand'; itemId: string; targetUserId: string }
  | { type: 'item_use'; itemId: string }
  | { type: 'item_secondary_use'; itemId: string }
  | { type: 'travelator_authoring'; action: 'new' | 'inspect' | 'set' | 'create'; requestId: string; travelatorId?: string; draft?: Omit<z.infer<typeof travelatorSchema>, 'id'>; field?: string; value?: string | number | boolean; operation?: RelativePropertyOperation; expectedRevision?: string }
  | { type: 'travelator_add'; name: string; startX: number; startY: number; endX: number; endY: number; floorZ: number; secondsPerSquare?: number; requestId?: string }
  | { type: 'travelator_update'; travelatorId: string; name?: string; startX?: number; startY?: number; endX?: number; endY?: number; floorZ?: number; secondsPerSquare?: number; requestId?: string }
  | { type: 'travelator_delete'; travelatorId: string; requestId?: string }
  | { type: 'region_add'; requestId?: string }
  | { type: 'platform_new'; requestId: string }
  | { type: 'platform_add'; requestId?: string; name: string; startX: number; startY: number; endX: number; endY: number; z: number; footstepSet?: string; teleportable?: boolean }
  | { type: 'platform_update'; platformId: string; field?: string; value?: string | number | boolean; operation?: RelativePropertyOperation; expectedRevision?: string; requestId?: string; name?: string; startX?: number; startY?: number; endX?: number; endY?: number; z?: number; footstepSet?: string; teleportable?: boolean }
  | { type: 'platform_delete'; platformId: string; expectedRevision?: string; requestId?: string }
  | { type: 'region_update'; regionId: string; field?: string; value?: string | number | boolean; operation?: RelativePropertyOperation; expectedRevision?: string; name?: string; requestId?: string }
  | { type: 'region_resize'; regionId: string; edge: 'west' | 'east' | 'south' | 'north'; delta: -1 | 1; requestId?: string }
  | { type: 'region_slide'; regionId: string; axis: 'x' | 'y'; delta: -1 | 1; requestId?: string }
  | { type: 'region_delete'; regionId: string; expectedRevision?: string; requestId?: string }
  | { type: 'ambiance_add'; requestId?: string }
  | { type: 'ambiance_update'; ambianceId: string; name?: string; soundId?: string; volume?: number; fadeDistance?: number; requestId?: string }
  | { type: 'ambiance_resize'; ambianceId: string; edge: 'west' | 'east' | 'south' | 'north'; delta: -1 | 1; requestId?: string }
  | { type: 'ambiance_slide'; ambianceId: string; axis: 'x' | 'y'; delta: -1 | 1; requestId?: string }
  | { type: 'ambiance_delete'; ambianceId: string; requestId?: string }
  | { type: 'structure_add_wall'; preset: string; direction: 'north' | 'south' | 'east' | 'west'; requestId?: string }
  | { type: 'structure_resize_wall'; structureId: string; endpoint: 'start' | 'end'; delta: -1 | 1; requestId?: string }
  | { type: 'structure_slide_wall'; structureId: string; delta: -1 | 1; requestId?: string }
  | { type: 'structure_rotate_wall'; structureId: string; orientation: 'horizontal' | 'vertical'; requestId?: string }
  | {
      type: 'structure_update_wall';
      requestId?: string;
      structureId: string;
      preset?: string;
      soundTransmission?: number;
      occlusionLowpassHz?: number;
      contactSound?: string;
    }
  | { type: 'structure_delete'; structureId: string; requestId?: string }
  | { type: 'item_piano_note'; itemId: string; keyId: string; midi: number; on: boolean }
  | { type: 'item_piano_recording'; itemId: string; action: 'toggle_record' | 'playback' | 'stop_playback' | 'stop_record' | 'demo' | 'stop_demo' | 'controls' }
  | {
      type: 'item_update';
      itemId: string;
      requestId?: string;
      fieldEdit?: {field: string; operation: 'set' | RelativePropertyOperation; value?: string | number | boolean; expectedVersion?: number};
      title?: string;
      params?: Record<string, unknown>;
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
