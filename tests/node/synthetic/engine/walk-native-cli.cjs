// Test-only clock adapter. The installed launcher installs its own genuine source-receipt
// bootstrap before importing application code. No loader, source or receipt is replaced here.
const path = require('node:path');
const offset = Number(process.env.GARDA_SYNTHETIC_NATIVE_CLOCK_MS);
if (!Number.isFinite(offset)) throw new Error('Invalid native walk clock offset');
const RealDate = Date;
globalThis.Date = class extends RealDate {
    constructor(...values) { super(...(values.length ? values : [RealDate.now() + offset])); }
    static now() { return RealDate.now() + offset; }
};
const launcher = path.resolve('garda-agent-orchestrator/bin/garda.js');
void require(launcher).main(process.argv.slice(2)).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
