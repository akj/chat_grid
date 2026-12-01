import { describe, expect, it, vi } from 'vitest';
import { createMainCommandMenu, projectMainModeCommands, SUPPORTED_MAIN_COMMANDS } from './mainModeCommands';
import { resolveMainModeCommand } from './mainCommandRouter';
import commands from './commandMenu.fixture.json';
import type { OutgoingMessage } from '../network/protocol';

describe('server normal command projection', () => {
  it('keeps server order, labels and help and skips unsupported future actions', () => {
    const rows = [{...commands[2],label:'Grid turn',tooltip:'Grid help'},commands[0],{...commands[1],id:'future'}];
    expect(projectMainModeCommands(rows)).toEqual(rows.slice(0,2));
    expect(projectMainModeCommands([])).toEqual([]);
  });

  it('matches replies to the current menu and honors an explicitly empty result', () => {
    const send = vi.fn((_packet: Extract<OutgoingMessage, { type: 'command_menu' }>) => true);
    const accept = vi.fn();
    let current = true;
    const menu = createMainCommandMenu({send,accept,isCurrent:()=>current});
    menu.open({mainHelpAvailable:true,chatMessageCount:false});
    const first = send.mock.calls[0][0];
    expect(first).toMatchObject({supportedIds:SUPPORTED_MAIN_COMMANDS,localFacts:{mainHelpAvailable:true,chatMessageCount:false}});
    menu.open({mainHelpAvailable:true,chatMessageCount:true});
    const second = send.mock.calls[1][0];
    menu.result({type:'command_menu_result',requestId:first.requestId,actions:commands});
    expect(menu.pending).toBe(true);
    expect(accept).not.toHaveBeenCalled();
    menu.result({type:'command_menu_result',requestId:second.requestId,actions:[]});
    expect(accept).toHaveBeenCalledExactlyOnceWith([]);
    menu.open({mainHelpAvailable:true,chatMessageCount:true});
    current = false;
    menu.result({type:'command_menu_result',requestId:send.mock.lastCall![0].requestId,actions:commands});
    expect(accept).toHaveBeenCalledTimes(1);
    menu.open({mainHelpAvailable:true,chatMessageCount:true});
    menu.cancel();
    current = true;
    menu.result({type:'command_menu_result',requestId:send.mock.lastCall![0].requestId,actions:commands});
    expect(accept).toHaveBeenCalledTimes(1);
  });

  it('keeps support IDs aligned with keyboard dispatch and the cabin menu action', () => {
    const codes = [
      ...Array.from({length:26},(_,i)=>`Key${String.fromCharCode(65+i)}`),
      ...Array.from({length:10},(_,i)=>`Digit${i}`),
      'Enter','Escape','Slash','Quote','Comma','Period','Equal','Minus','NumpadAdd','NumpadSubtract',
    ];
    const routed = new Set(codes.flatMap(code=>[false,true].map(shift=>resolveMainModeCommand(code,shift)).filter(command=>command!==null)));
    expect(new Set(SUPPORTED_MAIN_COMMANDS)).toEqual(new Set([...routed,'chooseElevatorFloor']));
    expect(new Set(SUPPORTED_MAIN_COMMANDS).size).toBe(SUPPORTED_MAIN_COMMANDS.length);
  });
});
