import { describe, expect, it, vi } from 'vitest';
import access from './builderAccess.fixture.json';
import { createInitialState } from '../state/gameState';
import { createWorldBuilderController } from './worldBuilderController';

function setup() {
  const state = createInitialState();
  state.builderCatalog.root = access.platformOnly;
  state.builderCatalog.platform = [
    { id: 'add', label: 'Add platform', tooltip: '', context: 'list' },
    { id: 'name', label: 'Name', tooltip: '', valueType: 'text', maxLength: 40 },
  ];
  state.mode = 'normal';
  const controller = createWorldBuilderController({
    state,
    hasPermission: () => false,
    send: vi.fn(),
    updateStatus: vi.fn(),
    announceMenuEntry: vi.fn(),
    blip: vi.fn(),
    confirm: vi.fn(),
    cancel: vi.fn(),
    applyTextInputEdit: vi.fn(),
    setReplaceTextOnNextType: vi.fn(),
    openOptionSelector: vi.fn(),
    openConfirmation: vi.fn(),
  });
  return { state, controller };
}

describe('projected builder access', () => {
  it('routes from the projected root independently of raw permissions', () => {
    const { state, controller } = setup();
    controller.open();
    expect(controller.hasActions()).toBe(true);
    controller.handleRoot('Enter', 'Enter');
    expect(state.mode).toBe('worldBuilderPlatformList');
  });

  it('closes an open screen when the projected category is revoked', () => {
    const { state, controller } = setup();
    controller.open();
    controller.handleRoot('Enter', 'Enter');
    state.builderCatalog.root = access.revoked;
    controller.reconcileAccess();
    expect(state.mode).toBe('normal');
  });

  it('keeps the root screen open when its projected category remains available', () => {
    const { state, controller } = setup();
    controller.open();
    state.builderCatalog.root = access.platformOnly;
    controller.reconcileAccess();
    expect(state.mode).toBe('worldBuilder');
  });
});
