import { describe, it, expect } from 'vitest';
import {
  encodeRequest,
  encodeNotification,
  encodeResult,
  encodeError,
  parseMessage,
  selectPermissionOption,
  textFromUpdate,
  thoughtFromUpdate,
  noticeFromUpdate,
  stopReasonOf,
  sessionIdOf,
  currentModelOf,
  sessionIdFromUpdate,
  stateFromUpdate,
} from './acp-protocol.js';

describe('acp-protocol', () => {
  it('encodes a newline-terminated JSON-RPC request', () => {
    const line = encodeRequest(7, 'session/new', { cwd: 'C:\\repo' });
    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual({
      jsonrpc: '2.0',
      id: 7,
      method: 'session/new',
      params: { cwd: 'C:\\repo' },
    });
  });

  it('encodes a newline-terminated JSON-RPC notification', () => {
    const line = encodeNotification('session/cancel', { sessionId: 's1' });
    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual({
      jsonrpc: '2.0',
      method: 'session/cancel',
      params: { sessionId: 's1' },
    });
  });

  it('parses a successful response with a numeric id', () => {
    const msg = parseMessage(
      JSON.stringify({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } }),
    );
    expect(msg).toEqual({
      kind: 'response',
      id: 3,
      result: { stopReason: 'end_turn' },
      error: null,
    });
  });

  it('parses an error response and defaults missing code/message', () => {
    const withFields = parseMessage(
      JSON.stringify({ id: 1, error: { code: -32000, message: 'boom' } }),
    );
    expect(withFields).toEqual({
      kind: 'response',
      id: 1,
      result: null,
      error: { code: -32000, message: 'boom' },
    });

    const defaulted = parseMessage(JSON.stringify({ id: 2, error: {} }));
    expect(defaulted).toEqual({
      kind: 'response',
      id: 2,
      result: null,
      error: { code: -1, message: 'ACP error' },
    });

    // A non-object error is treated as "no error".
    const noError = parseMessage(JSON.stringify({ id: 4, error: 'nope', result: {} }));
    expect(noError).toMatchObject({ kind: 'response', id: 4, error: null });
  });

  it('parses a notification with a method', () => {
    const msg = parseMessage(
      JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { a: 1 } }),
    );
    expect(msg).toEqual({
      kind: 'notification',
      method: 'session/update',
      params: { a: 1 },
    });
  });

  it('classifies a message with both id and method as an agent request', () => {
    const msg = parseMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 9,
        method: 'session/request_permission',
        params: { sessionId: 's1', options: [] },
      }),
    );
    expect(msg).toEqual({
      kind: 'request',
      id: 9,
      method: 'session/request_permission',
      params: { sessionId: 's1', options: [] },
    });
  });

  it('encodes JSON-RPC result and error responses', () => {
    expect(JSON.parse(encodeResult(5, { outcome: { outcome: 'cancelled' } }))).toEqual(
      { jsonrpc: '2.0', id: 5, result: { outcome: { outcome: 'cancelled' } } },
    );
    const err = encodeError(6, -32601, 'nope');
    expect(err.endsWith('\n')).toBe(true);
    expect(JSON.parse(err)).toEqual({
      jsonrpc: '2.0',
      id: 6,
      error: { code: -32601, message: 'nope' },
    });
  });

  it('selects a granting permission option by preference, then falls back', () => {
    expect(
      selectPermissionOption({
        options: [
          { optionId: 'once', kind: 'allow_once' },
          { optionId: 'always', kind: 'allow_always' },
          { optionId: 'no', kind: 'reject_once' },
        ],
      }),
    ).toBe('always');
    expect(
      selectPermissionOption({
        options: [
          { optionId: 'once', kind: 'allow_once' },
          { optionId: 'no', kind: 'reject_once' },
        ],
      }),
    ).toBe('once');
    expect(
      selectPermissionOption({
        options: [{ optionId: 'allowish', kind: 'allow_something' }],
      }),
    ).toBe('allowish');
    // No allow option at all: still reply decisively with the first offered.
    expect(
      selectPermissionOption({ options: [{ optionId: 'nope', kind: 'reject_once' }] }),
    ).toBe('nope');
    // An option missing its kind defaults to a non-granting empty kind.
    expect(
      selectPermissionOption({ options: [{ optionId: 'bare' }] }),
    ).toBe('bare');
    // Malformed/empty options yield null so the client cancels.
    expect(selectPermissionOption({ options: [] })).toBeNull();
    expect(selectPermissionOption({ options: [{ kind: 'allow_once' }] })).toBeNull();
    expect(selectPermissionOption({ options: [42, null] })).toBeNull();
    expect(selectPermissionOption({})).toBeNull();
    expect(selectPermissionOption(null)).toBeNull();
  });

  it('returns null for blank, non-JSON, non-object, and shapeless messages', () => {
    expect(parseMessage('')).toBeNull();
    expect(parseMessage('   ')).toBeNull();
    expect(parseMessage('not json')).toBeNull();
    expect(parseMessage('[1,2,3]')).toBeNull();
    expect(parseMessage('42')).toBeNull();
    expect(parseMessage(JSON.stringify({ jsonrpc: '2.0' }))).toBeNull();
  });

  it('extracts assistant text only from agent_message_chunk text content', () => {
    const chunk = textFromUpdate({
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
    });
    expect(chunk).toBe('hi');

    expect(
      textFromUpdate({ update: { sessionUpdate: 'usage_update', used: 1 } }),
    ).toBeNull();
    expect(
      textFromUpdate({
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'image' } },
      }),
    ).toBeNull();
    expect(
      textFromUpdate({
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 42 } },
      }),
    ).toBeNull();
    expect(textFromUpdate({ update: 'nope' })).toBeNull();
    expect(
      textFromUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'flat' },
      }),
    ).toBe('flat');
    expect(textFromUpdate(null)).toBeNull();
  });

  it('extracts reasoning text only from agent_thought_chunk text content', () => {
    expect(
      thoughtFromUpdate({
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'pondering' } },
      }),
    ).toBe('pondering');

    expect(
      thoughtFromUpdate({
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
      }),
    ).toBeNull();
    expect(
      thoughtFromUpdate({
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'image' } },
      }),
    ).toBeNull();
    expect(
      thoughtFromUpdate({
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 7 } },
      }),
    ).toBeNull();
    expect(thoughtFromUpdate({ update: 'nope' })).toBeNull();
    expect(thoughtFromUpdate(null)).toBeNull();
  });

  it('formats tool_call updates into a readable notice line', () => {
    expect(
      noticeFromUpdate({
        update: { sessionUpdate: 'tool_call', title: 'Read package.json' },
      }),
    ).toBe('🔧 Read package.json');
    expect(
      noticeFromUpdate({ update: { sessionUpdate: 'tool_call', title: '   ' } }),
    ).toBe('🔧 Working…');
    expect(
      noticeFromUpdate({ update: { sessionUpdate: 'tool_call' } }),
    ).toBe('🔧 Working…');
    expect(
      noticeFromUpdate({
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
      }),
    ).toBeNull();
    expect(noticeFromUpdate(null)).toBeNull();
  });

  it('reads stop reason, state, and session id defensively', () => {
    expect(stopReasonOf({ stopReason: 'end_turn' })).toBe('end_turn');
    expect(stopReasonOf({ stopReason: 5 })).toBeNull();
    expect(stopReasonOf(null)).toBeNull();

    expect(sessionIdOf({ sessionId: 'abc' })).toBe('abc');
    expect(sessionIdOf({ sessionId: '' })).toBeNull();
    expect(sessionIdOf({ sessionId: 9 })).toBeNull();
    expect(sessionIdOf(null)).toBeNull();
    expect(currentModelOf({ models: { currentModelId: 'gpt-5.4' } })).toBe('gpt-5.4');
    expect(currentModelOf({ models: { currentModelId: '' } })).toBeNull();
    expect(currentModelOf({ models: null })).toBeNull();
    expect(currentModelOf(null)).toBeNull();

    expect(sessionIdFromUpdate({ sessionId: 'sess-1' })).toBe('sess-1');
    expect(sessionIdFromUpdate({ sessionId: '' })).toBeNull();
    expect(sessionIdFromUpdate({ sessionId: 1 })).toBeNull();
    expect(sessionIdFromUpdate(null)).toBeNull();

    expect(
      stateFromUpdate({
        sessionId: 'sess-1',
        update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled' },
      }),
    ).toEqual({ state: 'idle', stopReason: 'cancelled' });
    expect(
      stateFromUpdate({
        sessionUpdate: 'state_update',
        state: 'running',
      }),
    ).toEqual({ state: 'running', stopReason: null });
    expect(stateFromUpdate({ update: { sessionUpdate: 'usage_update' } })).toBeNull();
    expect(stateFromUpdate({ update: { sessionUpdate: 'state_update', state: 9 } })).toBeNull();
    expect(stateFromUpdate(null)).toBeNull();
  });
});
