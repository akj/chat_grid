import type { CommandDescriptor } from './commandTypes';
import type { MainModeCommand } from './mainCommandRouter';

export type MainModeCommandAvailabilityContext = {
  voiceSendAllowed: boolean;
  mainHelpAvailable: boolean;
  hasAdminActions: boolean;
  hasWorldBuilder: boolean;
  itemTypeCount: number;
  visibleItemCount: number;
  userCount: number;
  chatMessageCount: number;
  hasCarriedItem: boolean;
  squareItemCount: number;
  usableItemCount: number;
  nearbyDoorCount?: number;
  nearbyKeypad?: boolean;
  manageableItemCount: number;
  hasEditableItemTarget: boolean;
  hasInspectableItemTarget: boolean;
};

type MainModeCommandDescriptor = CommandDescriptor<MainModeCommand> & {
  isAvailable: (context: MainModeCommandAvailabilityContext) => boolean;
};

const MAIN_MODE_COMMANDS: MainModeCommandDescriptor[] = [
  {
    id: 'editNickname',
    label: 'Edit nickname',
    shortcut: 'N',
    tooltip: 'Edit your current nickname.',
    section: 'Users',
    isAvailable: () => true,
  },
  {
    id: 'toggleMute',
    label: 'Mute or unmute microphone',
    shortcut: 'M',
    tooltip: 'Toggle local microphone mute.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'toggleOutputMode',
    label: 'Toggle stereo or mono output',
    shortcut: 'Shift+M',
    tooltip: 'Switch between stereo and mono output.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'toggleLoopback',
    label: 'Toggle loopback monitor',
    shortcut: 'Shift+1',
    tooltip: 'Toggle local microphone loopback monitoring.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'toggleVoiceLayer',
    label: 'Toggle voice layer',
    shortcut: '1',
    tooltip: 'Enable or disable voice audio.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'toggleItemLayer',
    label: 'Toggle item layer',
    shortcut: '2',
    tooltip: 'Enable or disable item sounds.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'toggleMediaLayer',
    label: 'Toggle media layer',
    shortcut: '3',
    tooltip: 'Enable or disable media audio such as radio.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'toggleHrtf',
    label: 'Toggle HRTF mode',
    shortcut: 'Shift+4',
    tooltip: 'Toggle HRTF spatial audio.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'toggleWorldLayer',
    label: 'Toggle world layer',
    shortcut: '4',
    tooltip: 'Enable or disable other world sounds.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'masterVolumeUp',
    label: 'Raise master volume',
    shortcut: '=',
    tooltip: 'Increase overall output volume.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'masterVolumeDown',
    label: 'Lower master volume',
    shortcut: '-',
    tooltip: 'Decrease overall output volume.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'openEffectSelect',
    label: 'Open effect select',
    shortcut: 'Shift+E',
    tooltip: 'Open the effects menu.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'effectValueUp',
    label: 'Raise active effect value',
    shortcut: 'Shift+=',
    tooltip: 'Increase the selected effect amount.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'effectValueDown',
    label: 'Lower active effect value',
    shortcut: 'Shift+-',
    tooltip: 'Decrease the selected effect amount.',
    section: 'Audio',
    isAvailable: () => true,
  },
  {
    id: 'turnLeft',
    label: 'Turn left 45 degrees',
    shortcut: 'Q',
    tooltip: 'Turn left 45 degrees.',
    section: 'Navigation',
    isAvailable: () => true,
  },
  {
    id: 'turnRight',
    label: 'Turn right 45 degrees',
    shortcut: 'E',
    tooltip: 'Turn right 45 degrees.',
    section: 'Navigation',
    isAvailable: () => true,
  },
  {
    id: 'speakFacing',
    label: 'Announce facing direction',
    shortcut: 'F',
    tooltip: 'Announce the direction you are facing.',
    section: 'Navigation',
    isAvailable: () => true,
  },
  {
    id: 'speakCoordinates',
    label: 'Speak coordinates',
    shortcut: 'C',
    tooltip: 'Announce your current coordinates.',
    section: 'Navigation',
    isAvailable: () => true,
  },
  {
    id: 'openMicGainEdit',
    label: 'Set microphone gain',
    shortcut: 'V',
    tooltip: 'Open microphone gain editing.',
    section: 'Audio',
    isAvailable: (context) => context.voiceSendAllowed,
  },
  {
    id: 'calibrateMicrophone',
    label: 'Calibrate microphone',
    shortcut: 'Shift+V',
    tooltip: 'Run microphone calibration.',
    section: 'Audio',
    isAvailable: (context) => context.voiceSendAllowed,
  },
  {
    id: 'useItem',
    label: 'Use item or door',
    shortcut: 'Enter',
    tooltip: 'Use an item or adjacent door.',
    section: 'Items',
    isAvailable: (context) => context.usableItemCount > 0 || !!context.nearbyDoorCount,
  },
  {
    id: 'secondaryUseItem',
    label: 'Secondary item action or door lock',
    shortcut: 'Shift+Enter',
    tooltip: 'Secondary item action.',
    section: 'Items',
    isAvailable: (context) => context.usableItemCount > 0 || !!context.nearbyKeypad,
  },
  {
    id: 'speakUsers',
    label: 'Speak connected users',
    shortcut: 'U',
    tooltip: 'Announce connected users including yourself.',
    section: 'Users',
    isAvailable: () => true,
  },
  {
    id: 'addItem',
    label: 'Add item',
    shortcut: 'Shift+A',
    tooltip: 'Open the add-item menu.',
    section: 'Items',
    isAvailable: (context) => context.itemTypeCount > 0,
  },
  {
    id: 'locateNearestItem',
    label: 'Locate nearest item',
    shortcut: 'I',
    tooltip: 'Announce the nearest visible item.',
    section: 'Items',
    isAvailable: (context) => context.visibleItemCount > 0,
  },
  {
    id: 'listItems',
    label: 'List items',
    shortcut: 'Shift+I',
    tooltip: 'Open the nearby item list and teleport with Enter.',
    section: 'Items',
    isAvailable: (context) => context.visibleItemCount > 0,
  },
  {
    id: 'pickupDropItem',
    label: 'Pick up or drop item',
    shortcut: 'Shift+D',
    tooltip: 'Pick up or drop item.',
    section: 'Items',
    isAvailable: (context) => context.hasCarriedItem || context.squareItemCount > 0,
  },
  {
    id: 'speakHeldItems',
    label: 'What are you holding?',
    shortcut: 'H',
    tooltip: 'What are you holding?',
    section: 'Items',
    isAvailable: () => true,
  },
  {
    id: 'openItemManagement',
    label: 'Manage items',
    shortcut: 'Z',
    tooltip: 'Manage items.',
    section: 'Items',
    isAvailable: (context) => context.manageableItemCount > 0,
  },
  {
    id: 'editItem',
    label: 'Edit item properties',
    shortcut: 'O',
    tooltip: 'Edit item properties.',
    section: 'Items',
    isAvailable: (context) => context.hasEditableItemTarget,
  },
  {
    id: 'inspectItem',
    label: 'Inspect item properties',
    shortcut: 'Shift+O',
    tooltip: 'Read all item properties.',
    section: 'Items',
    isAvailable: (context) => context.hasInspectableItemTarget,
  },
  {
    id: 'pingServer',
    label: 'Ping server',
    shortcut: 'P',
    tooltip: 'Measure round-trip latency to the server.',
    section: 'Network',
    isAvailable: () => true,
  },
  {
    id: 'locateNearestUser',
    label: 'Locate nearest user',
    shortcut: 'L',
    tooltip: 'Announce the nearest connected user.',
    section: 'Users',
    isAvailable: (context) => context.userCount > 0,
  },
  {
    id: 'listUsers',
    label: 'List users',
    shortcut: 'Shift+L',
    tooltip: 'Open the user list; Enter teleports and left or right adjust listen volume.',
    section: 'Users',
    isAvailable: (context) => context.userCount > 0,
  },
  {
    id: 'openHelp',
    label: 'Open help',
    shortcut: '?',
    tooltip: 'Open the main help viewer.',
    section: 'Help',
    isAvailable: (context) => context.mainHelpAvailable,
  },
  {
    id: 'openChat',
    label: 'Open chat',
    shortcut: '/',
    tooltip: 'Start typing a chat message.',
    section: 'Chat',
    isAvailable: () => true,
  },
  {
    id: 'openPrivateChat',
    label: 'Send private message',
    shortcut: "'",
    tooltip: 'Enter a full nickname and a message for that person.',
    section: 'Chat',
    isAvailable: () => true,
  },
  {
    id: 'openWorldBuilder',
    label: 'Open World Builder',
    shortcut: 'Shift+W',
    tooltip: 'Create and manage world structures when permitted.',
    section: 'World Builder',
    isAvailable: (context) => context.hasWorldBuilder,
  },
  {
    id: 'openAdminMenu',
    label: 'Open users',
    shortcut: 'Shift+Z',
    tooltip: 'List registered users and open available user actions.',
    section: 'Users',
    isAvailable: (context) => context.hasAdminActions,
  },
  {
    id: 'chatPrev',
    label: 'Previous chat message',
    shortcut: ',',
    tooltip: 'Read the previous buffered chat message.',
    section: 'Chat',
    isAvailable: (context) => context.chatMessageCount > 0,
  },
  {
    id: 'chatNext',
    label: 'Next chat message',
    shortcut: '.',
    tooltip: 'Read the next buffered chat message.',
    section: 'Chat',
    isAvailable: (context) => context.chatMessageCount > 0,
  },
  {
    id: 'chatFirst',
    label: 'First chat message',
    shortcut: 'Shift+,',
    tooltip: 'Jump to the first buffered chat message.',
    section: 'Chat',
    isAvailable: (context) => context.chatMessageCount > 0,
  },
  {
    id: 'chatLast',
    label: 'Last chat message',
    shortcut: 'Shift+.',
    tooltip: 'Jump to the last buffered chat message.',
    section: 'Chat',
    isAvailable: (context) => context.chatMessageCount > 0,
  },
  {
    id: 'escape',
    label: 'Disconnect prompt',
    shortcut: 'Escape',
    tooltip: 'Press once for a disconnect prompt and again to disconnect.',
    section: 'System',
    isAvailable: () => true,
  },
];

export function getAvailableMainModeCommands(
  context: MainModeCommandAvailabilityContext,
): MainModeCommandDescriptor[] {
  return MAIN_MODE_COMMANDS.filter((command) => command.isAvailable(context));
}
