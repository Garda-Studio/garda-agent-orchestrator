import { expect, test } from 'vitest';
import { double } from '../src/total.js';

test('double_zero', () => {
    expect(double(0)).toBe(0);
});

test('double_task', () => {
    expect(double(2)).toBe(4);
});
