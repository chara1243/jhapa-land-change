const $ = id => document.getElementById(id);
const COLORS = {'Stable cropland':'#f4d35e','Abandonment candidate':'#d00000','Converted to built-up':'#6a4c93',
  'Converted to water/bare':'#1d78c1','Intermittent cropping':'#f77f00','New cropland':'#80b918','Cropland to possible tea':'#006d5b'};
const PAL = ['#1d78c1','#f77f00','#2d6a4f','#d00000','#6a4c93','#e0a800','#80b918'];
const fmt = (n, d = 1) => n.toLocaleString('en', {maximumFractionDigits: d});
const sum = a => a.reduce((s, v) => s + v, 0);
Chart.defaults.color = getComputedStyle(document.body).color;

const csv = name => new Promise((resolve, reject) => Papa.parse(`data/${name}.csv`, {
  download: true, header: true, dynamicTyping: true, skipEmptyLines: true,
  complete: r => {
    $('downloads').insertAdjacentHTML('beforeend', `<li><a href="data/${name}.csv" download>${name}.csv</a></li>`);
    resolve(r.data);
  },
  error: reject
}));

// ---------- Reusable chart card with a type switcher ----------
const NAMES = {line:'Line', area:'Area', bar:'Bar', hbar:'Horizontal bar', stacked:'Stacked bar',
  pie:'Pie', doughnut:'Doughnut', polarArea:'Polar area', radar:'Radar', scatter:'Scatter',
  bubble:'Bubble', histogram:'Histogram'};

function card(parent, title, types, data, axes = {}) {
  const el = document.createElement('div');
  el.className = 'card';
  el.innerHTML = `<h3>${title}</h3><div class="bar"><select aria-label="Chart type">${
    types.map(t => `<option value="${t}">${NAMES[t]}</option>`).join('')
  }</select><button>Save PNG</button></div><div class="plot"><canvas></canvas></div>`;
  $(parent).append(el);
  const select = el.querySelector('select');
  let chart;
  function draw() {
    const t = select.value;
    const round = ['pie','doughnut','polarArea'].includes(t);
    const type = {area:'line', hbar:'bar', stacked:'bar', histogram:'bar'}[t] || t;
    const datasets = data.datasets.map((d, i) => {
      const color = d.color || PAL[i % PAL.length];
      const fill = round ? (d.colors || PAL) : (d.colors || color);
      return {...d, backgroundColor: t === 'area' || t === 'radar' ? color + '55' : fill,
        borderColor: round ? '#fff' : (t === 'bar' || t === 'hbar' ? fill : color),
        fill: t === 'area' || t === 'radar',
        barPercentage: t === 'histogram' ? 1 : 0.9, categoryPercentage: t === 'histogram' ? 1 : 0.8};
    });
    const xy = ['scatter','bubble'].includes(t);
    const options = {maintainAspectRatio: false, indexAxis: t === 'hbar' ? 'y' : 'x',
      plugins: {legend: {display: round || datasets.length > 1}}};
    if (!round && t !== 'radar') {
      options.scales = {x: {stacked: t === 'stacked', title: {display: !!axes.x, text: axes.x}},
                        y: {stacked: t === 'stacked', title: {display: !!axes.y, text: axes.y}}};
    }
    if (xy) {
      options.plugins.tooltip = {callbacks: {label: c =>
        `${c.raw.name}: ${fmt(c.raw.x, 2)}, ${fmt(c.raw.y, 2)}`}};
    }
    if (chart) chart.destroy();
    chart = new Chart(el.querySelector('canvas'), {type, data: {labels: data.labels, datasets}, options});
  }
  select.onchange = draw;
  el.querySelector('button').onclick = () => {
    const a = document.createElement('a');
    a.href = chart.toBase64Image();
    a.download = title.replace(/\W+/g, '_') + '.png';
    a.click();
  };
  draw();
}

// ---------- Trend statistics ----------
function trend(x, y) {
  const slopes = []; let S = 0; const n = y.length;
  for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) {
    slopes.push((y[j] - y[i]) / (x[j] - x[i]));
    S += Math.sign(y[j] - y[i]);
  }
  slopes.sort((a, b) => a - b);
  const m = Math.floor(slopes.length / 2);
  const slope = slopes.length % 2 ? slopes[m] : (slopes[m - 1] + slopes[m]) / 2;
  const z = S ? (S - Math.sign(S)) / Math.sqrt(n * (n - 1) * (2 * n + 5) / 18) : 0;
  const u = 1 / (1 + 0.2316419 * Math.abs(z));
  const p = 2 * 0.3989423 * Math.exp(-z * z / 2) *
    u * (0.3193815 + u * (-0.3565638 + u * (1.781478 + u * (-1.821256 + u * 1.330274))));
  return {slope, p: Math.min(p, 1)};
}

// ---------- Yearly series ----------
const series = {};
async function annual() {
  const area = $('area').value;
  const d = series[area] || (series[area] = await csv(area + '_annual_series'));
  if (area !== $('area').value) return;
  Object.values(Chart.instances).forEach(c => { if ($('annual').contains(c.canvas)) c.destroy(); });
  $('annual').innerHTML = '';
  const years = d.map(r => r.year), col = k => d.map(r => r[k]);
  card('annual', 'Land cover area', ['line','area','bar','stacked'], {labels: years, datasets: [
    {label:'Cropland', data: col('cropland_ha'), color:'#e0a800'},
    {label:'Trees', data: col('tree_ha'), color:'#2d6a4f'},
    {label:'Built-up', data: col('builtup_ha'), color:'#6a4c93'}]}, {y:'ha'});
  card('annual', 'NDVI on baseline cropland', ['line','area','bar'],
    {labels: years, datasets: [{label:'NDVI', data: col('cropland_ndvi'), color:'#1a9850'}]});
  card('annual', 'Monsoon rainfall, June to September', ['bar','line','area','radar'],
    {labels: years, datasets: [{label:'Rainfall (mm)', data: col('monsoon_rain_mm'), color:'#1d78c1'}]}, {y:'mm'});
  card('annual', 'Rainfall and cropland area', ['scatter'], {datasets: [{label:'Years',
    pointRadius: 6, data: d.map(r => ({x: r.monsoon_rain_mm, y: r.cropland_ha, name: r.year}))}]},
    {x:'Rainfall (mm)', y:'Cropland (ha)'});
  $('trends').innerHTML = '<tr><th>Measure</th><th>Theil-Sen change per year</th><th>Mann-Kendall p</th></tr>' +
    [['cropland_ha','Cropland (ha)',1],['tree_ha','Trees (ha)',1],['builtup_ha','Built-up (ha)',1],
     ['cropland_ndvi','Cropland NDVI',4],['monsoon_rain_mm','Monsoon rain (mm)',1]].map(([k, n, dp]) => {
      const t = trend(years, col(k));
      return `<tr><td>${n}</td><td>${fmt(t.slope, dp)}</td><td>${t.p.toFixed(3)}${t.p < 0.05 ? ' (significant)' : ''}</td></tr>`;
    }).join('');
}
$('area').onchange = annual;
annual();

// ---------- Mechinagar classes and factors, then municipalities ----------
async function mechinagar() {
  const P = 'Mechinagar_Municipality_';
  const classes = await csv(P + 'class_areas');
  const data = {labels: classes.map(r => r.class), datasets: [{label:'Hectares',
    data: classes.map(r => r.area_ha), colors: classes.map(r => COLORS[r.class])}]};
  card('mech', 'Area by change class (ha)', ['doughnut','pie','hbar','bar','polarArea'], data);

  const area = n => classes.find(r => r.class === n).area_ha;
  const lost = area('Abandonment candidate');
  const base = sum(classes.filter(r => r.class !== 'New cropland').map(r => r.area_ha));
  $('stats').innerHTML = [[fmt(base) + ' ha','Baseline cropland'], [fmt(lost) + ' ha','Abandonment candidates'],
    [fmt(100 * lost / base, 2) + '%','Candidate rate'], [fmt(area('New cropland')) + ' ha','New cropland']]
    .map(([v, l]) => `<div><b>${v}</b>${l}</div>`).join('');

  for (const [file, title] of [['by_Slope','slope'], ['by_Distance_to_Mechi_river','distance to river'], ['by_Chure','Chure position']]) {
    const d = await csv(P + file), labels = d.map(r => r.zone);
    card('mech', `Candidate rate by ${title} (%)`, ['bar','hbar','line','radar'],
      {labels, datasets: [{label:'Rate (%)', data: d.map(r => r.rate_pct), color:'#d00000'}]});
    card('mech', `Where candidates are, by ${title} (ha)`, ['pie','doughnut','bar','polarArea'],
      {labels, datasets: [{label:'Hectares', data: d.map(r => r.abandoned_ha), color:'#f77f00'}]});
  }
  return lost;
}

async function municipal(mechLost) {
  const d = await csv('Jhapa_municipal_abandonment');
  const unique = new Set(d.map(r => r.municipality)).size === d.length;
  const names = d.map((r, i) => unique ? r.municipality
    : Math.abs(r.abandoned_ha - mechLost) < 0.01 ? 'Mechinagar' : 'Unit ' + (i + 1));
  if (!unique) $('munnote').textContent =
    'The export holds the province name instead of local unit names, so units are numbered by rank. Mechinagar is matched by its area.';
  const rates = d.map(r => r.rate_pct);
  card('muni', 'Candidate rate (%)', ['hbar','bar','line','radar'],
    {labels: names, datasets: [{label:'Rate (%)', data: rates, color:'#d00000'}]});
  card('muni', 'Cropland kept and candidates (ha)', ['stacked','bar'], {labels: names, datasets: [
    {label:'Other baseline cropland', data: d.map(r => r.base_ha - r.abandoned_ha), color:'#e0a800'},
    {label:'Candidates', data: d.map(r => r.abandoned_ha), color:'#d00000'}]});
  const bins = [0, 0, 0, 0, 0];
  rates.forEach(v => bins[Math.min(4, Math.floor(v / 2.5))]++);
  card('muni', 'Spread of candidate rates', ['histogram','line'], {
    labels: ['0–2.5%','2.5–5%','5–7.5%','7.5–10%','10% and over'],
    datasets: [{label:'Local units', data: bins, color:'#6a4c93'}]}, {x:'Rate', y:'Number of units'});
  card('muni', 'Mean slope and candidate rate', ['scatter'], {datasets: [{label:'Units', pointRadius: 6,
    data: d.map((r, i) => ({x: r.slope_deg, y: r.rate_pct, name: names[i]}))}]}, {x:'Mean slope (°)', y:'Rate (%)'});
  card('muni', 'Cropland size, rate and candidate area', ['bubble'], {datasets: [{label:'Units',
    data: d.map((r, i) => ({x: r.base_ha, y: r.rate_pct, r: Math.sqrt(r.abandoned_ha) / 1.5, name: names[i]}))}]},
    {x:'Baseline cropland (ha)', y:'Rate (%)'});
}
mechinagar().then(municipal);

// ---------- Optional interactive map (needs data/boundary.geojson) ----------
fetch('data/boundary.geojson').then(r => r.ok ? r.json() : Promise.reject()).then(g => {
  $('map').hidden = false;
  const map = L.map('map');
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    {attribution: '© OpenStreetMap contributors'}).addTo(map);
  const b = L.geoJSON(g, {style: {color:'#000', fill: false}}).addTo(map).getBounds();
  map.fitBounds(b);
  const layers = {};
  ['change','tea','ndvi'].forEach(k => layers[k] = L.imageOverlay(`images/${k}.png`, b, {opacity: 0.85}));
  layers.change.addTo(map);
  L.control.layers(layers).addTo(map);
}).catch(() => {});
