import { afterEach, expect, it, vi } from 'vitest';
import { _resetLedClaimForTests, claimLeds, releaseLeds, sendFeedback } from './ledClaim';
import { _resetOutputStoreForTests, controllerOutputAttached } from './outputStore';
import { DDJ_SB2 } from './mappings/ddjSb2';
import { DDJ_FLX4 } from './mappings/ddjFlx4';

afterEach(() => {
  _resetOutputStoreForTests();
  _resetLedClaimForTests();
});

it('filters by controller, channel and note and restores current feedback on step change and close', () => {
  const output = { mapping: DDJ_SB2, send: vi.fn() };
  const other = { mapping: DDJ_FLX4, send: vi.fn() };
  controllerOutputAttached('out', output);
  controllerOutputAttached('other', other);
  sendFeedback(output, [0x90, 11, 0]);
  output.send.mockClear();
  claimLeds('lesson', DDJ_SB2.portNameMatch, ['0:11']);
  releaseLeds('someone-else');
  sendFeedback(output, [0x90, 11, 127]);
  expect(output.send).not.toHaveBeenCalled();
  sendFeedback(other, [0x90, 11, 127]);
  expect(other.send).toHaveBeenCalledWith([0x90, 11, 127]);
  sendFeedback(output, [0x91, 11, 127]);
  sendFeedback(output, [0x90, 12, 127]);
  sendFeedback(output, [0xb0, 11, 38]);
  expect(output.send).toHaveBeenCalledTimes(3);
  claimLeds('lesson', DDJ_SB2.portNameMatch, ['0:12']);
  expect(output.send).toHaveBeenLastCalledWith([0x90, 11, 127]);
  releaseLeds('lesson');
  expect(output.send).toHaveBeenLastCalledWith([0x90, 12, 127]);
});
