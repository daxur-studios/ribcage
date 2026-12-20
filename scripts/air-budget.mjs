// Run after pnpm build:web. Use an exclusive machine slot for timings.
import {pageDom} from '../test/browser-page.ts';
const html = await pageDom('',{page:'air-budget'});
const report = JSON.parse(html.match(/<pre id="results">([^<]+)<\/pre>/)[1]);
console.log(html.match(/hash 0x[0-9a-f]{16}/)[0],report.facts,report.stepsPerMode,'steps per crash mode,',report.flightSteps,'per flight mode');
for (const {mode,panels,ms,...outcome} of report.storms) {
  console.log(mode,panels,'panels',outcome);
  console.table(ms);
}
console.table(report.ms);
