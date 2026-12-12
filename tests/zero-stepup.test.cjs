'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)]
  .map(match => match[1])
  .filter(source => source.includes('function updateSIP()') && source.includes('function calcGoal()'));
assert.equal(scripts.length, 1, 'Load the real calculator application script');
const initOffset = scripts[0].lastIndexOf('\n// INIT\n');
assert.notEqual(initOffset, -1, 'Locate the unrelated full-page bootstrap');
// Keep the application's real state, formatters, math, and event handlers.
// Skip only full-page startup; these tests provide the DOM used by the two
// handlers directly. The VM is a harness, not an execution security boundary.
const applicationSource = scripts[0].slice(0, initOffset);

function createApp({ stepup = '10', language = 'en', enabled = true } = {}) {
  const elements = new Map();
  const charts = [];
  function element(id, value = '') {
    const result = { value, checked: false, style: {}, textContent: '', innerHTML: '' };
    elements.set(id, result);
    return result;
  }
  element('principal', '100000');
  element('rate', '12');
  element('years', '2');
  element('inflation', '6');
  element('v-stepup', stepup);
  element('stepup-toggle').checked = enabled;
  for (const id of ['stepup-block', 'sip-rate-sync-note', 'sip-rate-sync-text',
    'sip-results', 'sip-insight', 'goal-monthly', 'goal-sub', 'goal-extra']) {
    element(id);
  }
  element('goal-target', '1,00,000');
  element('goal-years', '5');
  element('goal-rate', '12');
  element('goal-stepup', stepup);
  element('sipChart').getContext = type => {
    assert.equal(type, '2d');
    return { canvas: elements.get('sipChart') };
  };
  const context = vm.createContext({
    document: {
      getElementById(id) {
        assert.ok(elements.has(id), `Unexpected DOM dependency: ${id}`);
        return elements.get(id);
      },
    },
    Chart: class {
      constructor(canvasContext, config) {
        assert.ok(canvasContext.canvas);
        charts.push(config);
      }
      destroy() {}
    },
    location: { search: '' },
    URLSearchParams,
  });
  vm.runInContext(applicationSource, context, { filename: 'index.html', timeout: 1000 });
  vm.runInContext(`sipAmt = 1000; sipRate = 12; LANG = ${JSON.stringify(language)};`,
    context, { timeout: 1000 });
  return {
    elements,
    updateSIP() {
      vm.runInContext('updateSIP()', context, { timeout: 1000 });
      return charts.at(-1);
    },
    calcGoal() {
      vm.runInContext('calcGoal()', context, { timeout: 1000 });
      return elements.get('goal-extra').textContent;
    },
  };
}

const rupees = value => '₹' + Math.round(value).toLocaleString('en-IN');

// Closed-form geometric series for the app's existing annual midpoint model.
// This deliberately does not call or reproduce its year-by-year calculator.
function annualCorpus(monthly, years, stepupPercent) {
  const growth = 1.12;
  const step = 1 + stepupPercent / 100;
  return monthly * 12 * Math.sqrt(growth) *
    (Math.pow(growth, years) - Math.pow(step, years)) / (growth - step);
}

function flatMonthlyGoal() {
  const monthlyRate = 0.12 / 12;
  return 100000 * monthlyRate /
    ((Math.pow(1 + monthlyRate, 5 * 12) - 1) * (1 + monthlyRate));
}

function sipMoneyCards(app) {
  return [...app.elements.get('sip-results').innerHTML.matchAll(/>(₹[^<]+)<\/div>/g)]
    .map(match => match[1]);
}

test('SIP preserves zero annual step-up in its calculations and rendered output', () => {
  for (const language of ['en', 'hi']) {
    for (const input of ['0', '0.0', ' 0 ', '0%']) {
      const app = createApp({ stepup: input, language });
      const chart = app.updateSIP();
      const stepped = chart.data.datasets[2];
      assert.equal(stepped.label, language === 'en' ? 'Step-up SIP (+0%/yr)' : 'Step-up SIP (0%/saal)',
        'ZERO_ANNUAL_STEPUP: SIP must render the requested 0%, not the 10% fallback');
      assert.equal(sipMoneyCards(app)[0], '₹24,000', 'Zero step-up keeps every monthly contribution at ₹1,000');
      assert.equal(sipMoneyCards(app)[1], rupees(annualCorpus(1000, 2, 0)));
      assert.deepEqual(Array.from(stepped.data), [0, 1, 2].map(year =>
        Math.round(annualCorpus(1000, year, 0))));
      assert.ok(app.elements.get('sip-insight').innerHTML.includes('₹24,000'));
      assert.equal(app.elements.get('v-stepup').value, input);
    }
  }
});

test('Goal planner preserves zero annual step-up in its rendered recommendation', () => {
  for (const language of ['en', 'hi']) {
    for (const input of ['0', '0.0', ' 0 ', '0%']) {
      const app = createApp({ stepup: input, language });
      const result = app.calcGoal();
      assert.ok(result.includes(language === 'en' ? '(0%/yr increase)' : '(0%/saal)'),
        'ZERO_ANNUAL_STEPUP: goal planner must render the requested 0%, not the 10% fallback');
      const expectedMonthly = rupees(flatMonthlyGoal());
      assert.ok(result.endsWith(expectedMonthly + (language === 'en' ? '/month' : '/mahine')),
        'A 0% step-up must not recommend the lower starting contribution for a 10% annual increase');
      assert.equal(app.elements.get('goal-monthly').textContent,
        expectedMonthly + (language === 'en' ? ' / month' : ' / mahine'));
      assert.equal(app.elements.get('goal-stepup').value, input);
    }
  }
});

test('SIP keeps existing positive annual step-up calculations', () => {
  for (const percent of [2.5, 5, 10]) {
    const app = createApp({ stepup: String(percent) });
    const chart = app.updateSIP();
    assert.equal(chart.data.datasets[2].label, `Step-up SIP (+${percent}%/yr)`);
    assert.equal(sipMoneyCards(app)[0], rupees(12000 * (2 + percent / 100)));
    assert.equal(sipMoneyCards(app)[1], rupees(annualCorpus(1000, 2, percent)));
    assert.equal(chart.data.datasets[2].data.at(-1), Math.round(annualCorpus(1000, 2, percent)));
  }
});

test('Goal planner keeps existing positive and formatted annual step-up inputs', () => {
  for (const [input, percent] of [['2.5', 2.5], ['5', 5], ['10', 10], ['1,0%', 10]]) {
    const app = createApp({ stepup: input });
    const result = app.calcGoal();
    const expected = rupees(100000 / annualCorpus(1, 5, percent));
    assert.equal(result,
      `With step-up SIP (${percent.toFixed(0)}%/yr increase), start from just: ${expected}/month`);
  }
});

test('SIP retains its 10% fallback for blank and invalid annual step-up input', () => {
  const defaultApp = createApp();
  const expectedChart = defaultApp.updateSIP();
  for (const input of ['', '   ', 'invalid', '.']) {
    const app = createApp({ stepup: input });
    const chart = app.updateSIP();
    assert.equal(chart.data.datasets[2].label, 'Step-up SIP (+10%/yr)');
    assert.deepEqual(Array.from(chart.data.datasets[2].data),
      Array.from(expectedChart.data.datasets[2].data));
    assert.equal(app.elements.get('sip-results').innerHTML, defaultApp.elements.get('sip-results').innerHTML);
  }
});

test('Goal planner retains its 10% fallback for blank and invalid annual step-up input', () => {
  const expected = createApp().calcGoal();
  for (const input of ['', '   ', 'invalid', '.']) {
    assert.equal(createApp({ stepup: input }).calcGoal(), expected);
  }
});

test('Turning annual step-up off still uses the existing flat SIP calculation', () => {
  for (const input of ['0', '10', 'invalid']) {
    const app = createApp({ stepup: input, enabled: false });
    const chart = app.updateSIP();
    const flatCorpus = 1000 * ((Math.pow(1.01, 24) - 1) / 0.01) * 1.01;
    assert.equal(chart.data.datasets.length, 2);
    assert.equal(app.elements.get('stepup-block').style.display, 'none');
    assert.equal(sipMoneyCards(app)[0], '₹24,000');
    assert.equal(sipMoneyCards(app)[1], rupees(flatCorpus));
  }
});
