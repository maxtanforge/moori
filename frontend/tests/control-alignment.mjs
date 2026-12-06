import assert from 'node:assert/strict';

function measureToolbar() {
  const label = document.querySelector('main label:has(> input[type=checkbox])');
  const toolbar = label.parentElement;
  const controls = [...toolbar.querySelectorAll('input:not([type=checkbox]),select,button,label:has(> input[type=checkbox])')];
  const errors = [];
  const center = box => box.top + box.height / 2;
  for (const control of controls) {
    const box = control.getBoundingClientRect();
    for (const other of controls) {
      const peer = other.getBoundingClientRect();
      if (Math.min(box.bottom, peer.bottom) - Math.max(box.top, peer.top) > 4 && Math.abs(center(box) - center(peer)) > 1) {
        errors.push([control.tagName, other.tagName, center(box) - center(peer)]);
      }
    }
    const check = control.querySelector('input[type=checkbox]');
    if (!check) continue;
    const tick = check.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(control.lastChild);
    const text = range.getBoundingClientRect();
    if (Math.abs(center(tick) - center(text)) > 2 || text.left < tick.right) errors.push('checkbox and caption');
    if (tick.width < 14 || Math.abs(tick.width - tick.height) > 1) errors.push('checkbox shape');
    if (box.height < (matchMedia('(pointer: coarse)').matches ? 44 : 36)) errors.push('label hit area: ' + box.height);
  }
  return errors;
}

function measureTimeline() {
  const lists = [...document.querySelectorAll('main section > h3 + ul')];
  return lists.map(list => {
    const heading = list.previousElementSibling.getBoundingClientRect();
    return [...list.children].every(item => {
      const range = document.createRange();
      range.selectNodeContents(item.firstChild);
      const text = range.getBoundingClientRect();
      return text.width > 0 && Math.abs(text.left - heading.left) <= 1;
    });
  });
}

export async function checkControlAlignment({navigate, viewport, until, evaluate, touch, screenshot}) {
  const root = '/nodes/local/';
  const instance = '2'.padStart(64, '0');
  const pages = [root + 'monitor', root + 'containers/' + instance + '/monitor', root + 'containers/' + instance + '/logs'];
  for (const [width, coarse] of [[1440,false],[390,true],[320,true]]) {
    await touch(coarse);
    await viewport(width, 900);
    await until("matchMedia('(pointer: coarse)').matches === " + coarse);
    for (const path of pages) {
      await navigate(path);
      await until('location.pathname === ' + JSON.stringify(path) + " && document.querySelector('main label input[type=checkbox]')");
      const errors = await evaluate('(' + measureToolbar.toString() + ')()');
      assert.deepEqual(errors, [], path + ' at ' + width);
      if (path.endsWith('/monitor')) {
        await until("document.querySelector('main figure canvas') && document.querySelectorAll('main section > h3 + ul > li time').length >= 2");
        assert.deepEqual(await evaluate('(' + measureTimeline.toString() + ')()'), [true, true], 'event and alert rows align with headings at ' + width + ': ' + path);
        if (path === root + 'monitor' && width !== 320) {
          await screenshot('monitor-controls-' + width);
          await evaluate("document.querySelector('main section > h3 + ul').scrollIntoView({block:'center'})");
          await screenshot('monitor-timeline-' + width);
        }
      }
    }
    await navigate(root + 'containers');
    await until("document.querySelector('main a.action-link') && document.querySelector('main select')");
    assert.ok(await evaluate("Math.abs(document.querySelector('main select').offsetHeight - document.querySelector('main a.action-link').offsetHeight) <= 1"), 'action link height at ' + width);
  }
  await navigate(root + 'images');
  const importButton = "Array.from(document.querySelectorAll('main button')).find(b => b.textContent === '导入镜像' || b.textContent === 'Import image')";
  for (const language of ['zh-CN','en']) {
    await until(importButton);
    if (await evaluate('document.documentElement.lang') !== language) {
      await evaluate("document.querySelector('.language-menu summary').click()");
      await evaluate("document.querySelector('[data-locale=en]').click()");
      await until("document.documentElement.lang === 'en'");
    }
    await evaluate(importButton + '.click()');
    const field = "document.querySelector('dialog[open] label:has(input[type=checkbox])')";
    await until(field);
    const geometry = await evaluate("(() => { const label = " + field + "; const box=label.getBoundingClientRect(); const caption=label.querySelector('span').getBoundingClientRect(); const checkbox=label.querySelector('input').getBoundingClientRect(); return {wrapped:caption.height > 1.5 * parseFloat(getComputedStyle(label).lineHeight), fits:checkbox.right <= caption.left && caption.right <= box.right + 1 && box.right <= innerWidth}; })()");
    assert.deepEqual(geometry, {wrapped:true, fits:true}, language + ' image import consent at 320px');
    await evaluate(field + ".querySelector('span').click()");
    assert.ok(await evaluate(field + ".querySelector('input').checked"), 'clicking wrapped text toggles consent');
    await navigate(root + 'images');
  }
  await until("document.querySelector('.language-menu summary')");
  await evaluate("document.querySelector('.language-menu summary').click(); document.querySelector('[data-locale=zh-CN]').click()");
  await until("document.documentElement.lang === 'zh-CN'");
  await touch(false);
}
