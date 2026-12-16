import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
const ext=path.join(process.env.GITHUB_WORKSPACE,'apps/extension/dist');
const ctx=await chromium.launchPersistentContext(path.join(process.env.LAB,'chromium'),{
  headless:false, channel:'chromium', chromiumSandbox:true,
  args:['--disable-extensions-except='+ext,'--load-extension='+ext],
  viewport:null,
});
try {
  const worker=ctx.serviceWorkers()[0]??await ctx.waitForEvent('serviceworker',{timeout:15000});
  if(new URL(worker.url()).host!=='fpcegcbemljdnihmoaejmmbpijdffgfn')
    throw new Error('Expected development extension not installed');
  const page=ctx.pages()[0]??await ctx.newPage();
  await page.goto(process.env.PAGE_URL);
  await page.locator('img[alt=fixture]').waitFor({state:'visible'});
  if(!await page.locator('img').evaluate(i=>i.complete&&i.naturalWidth===32))
    throw new Error('fixture PNG did not load');
  await page.bringToFront();
  fs.writeFileSync(path.join(process.env.LAB,'browser-ready'),worker.url());
  await new Promise(resolve=>ctx.once('close',resolve));
} finally { await ctx.close().catch(()=>{}); }
