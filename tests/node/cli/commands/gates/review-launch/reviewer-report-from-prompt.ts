import assert from 'node:assert/strict';

export function readReviewerReportTemplate(prompt: string): Record<string, unknown> {
    const json = /^Required review JSON template:\r?\n```json\r?\n([\s\S]+?)\r?\n```$/mu.exec(prompt)?.[1];
    assert.ok(json, 'The launch prompt must contain the exact review JSON template.');
    return JSON.parse(json) as Record<string, unknown>;
}
