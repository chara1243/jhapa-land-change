// =====================================================================
// JHAPA / MECHINAGAR / MECHI: CROPLAND ABANDONMENT, TEA, NDVI TREND
// Paste into a NEW Earth Engine script (no existing Imports block).
// =====================================================================

// ---------- 0. ASSETS AND SETTINGS ----------
var ROOT = 'projects/arctic-plasma-486709-s4/assets/';
var mechinagar     = ee.FeatureCollection(ROOT + 'mechinagar');
var municipalities = ee.FeatureCollection(ROOT + 'Nepal_shp_Municipalities');
var mechiwatershed = ee.FeatureCollection(ROOT + 'mechi_watershed');
var mechiriver     = ee.FeatureCollection(ROOT + 'mechirivers');
var churenepal     = ee.FeatureCollection(ROOT + 'ChureNepal');

var CFG = {
  years: [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026],
  baseYears: [2017, 2018, 2019],
  recentYears: [2024, 2025, 2026],
  scale: 30,            // statistics scale (m)
  folder: 'GEE_Jhapa',
  distField: null,      // set manually if auto-detection is wrong, e.g. 'DISTRICT'
  nameField: null,      // e.g. 'GaPa_NaPa'
  teaTraining: null     // optional: points with property tea = 1 or 0
};

// ---------- 1. FIND DISTRICT AND NAME FIELDS ----------
var props = municipalities.first().propertyNames().getInfo();
function findField(regex) {
  var hit = props.filter(function(p) { return regex.test(p); });
  return hit.length ? hit[0] : null;
}
var distField = CFG.distField || findField(/dist/i);
var nameField = CFG.nameField || findField(/gapa|napa|palika|mun|^name|_name/i);
print('Municipality fields:', props);
print('Using district field:', distField, 'name field:', nameField);

var jhapaBox = ee.Geometry.Rectangle([87.64, 26.33, 88.22, 26.83]);
var jhapaMun = distField ?
  municipalities.filter(ee.Filter.inList(distField, ['Jhapa', 'JHAPA', 'jhapa'])) :
  municipalities.filterBounds(jhapaBox);
jhapaMun = ee.FeatureCollection(ee.Algorithms.If(
  jhapaMun.size().gt(0), jhapaMun, municipalities.filterBounds(jhapaBox)));

var AOIS = {
  'Mechinagar Municipality': mechinagar,
  'Mechi Watershed': mechiwatershed,
  'Jhapa District': jhapaMun
};

// ---------- 2. DATA ----------
var dem = ee.Image('USGS/SRTMGL1_003');
var slopeDeg = ee.Terrain.slope(dem);

function dwYear(y, geom) {
  return ee.ImageCollection('GOOGLE/DYNAMICWORLD/V1')
    .filterBounds(geom).filterDate(y + '-01-01', (y + 1) + '-01-01');
}
function annualLabel(y, geom) {
  return dwYear(y, geom).select('label').mode().rename('label');
}

function landsatNdvi(y, geom) {
  function prep(img) {
    var qa = img.select('QA_PIXEL');
    var clear = qa.bitwiseAnd(30).eq(0);   // bits 1-4: cloud, cirrus, shadow
    var sr = img.select(['SR_B5', 'SR_B4']).multiply(0.0000275).add(-0.2);
    return sr.normalizedDifference(['SR_B5', 'SR_B4']).rename('NDVI').updateMask(clear);
  }
  return ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
    .merge(ee.ImageCollection('LANDSAT/LC09/C02/T1_L2'))
    .filterBounds(geom).filterDate(y + '-01-01', (y + 1) + '-01-01')
    .map(prep).median().rename('NDVI');
}

function s2Features(y1, y2, geom) {
  var cs = ee.ImageCollection('GOOGLE/CLOUD_SCORE_PLUS/V1/S2_HARMONIZED');
  var col = ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
    .filterBounds(geom).filterDate(y1 + '-01-01', (y2 + 1) + '-01-01')
    .linkCollection(cs, ['cs_cdf'])
    .map(function(img) {
      var s = img.select(['B4', 'B5', 'B8', 'B11']).divide(10000);
      return s.addBands(s.normalizedDifference(['B8', 'B4']).rename('NDVI'))
        .addBands(s.normalizedDifference(['B8', 'B5']).rename('NDRE'))
        .updateMask(img.select('cs_cdf').gte(0.6));
    });
  var pct = col.select('NDVI').reduce(ee.Reducer.percentile([10, 50, 90]));
  var amp = pct.select('NDVI_p90').subtract(pct.select('NDVI_p10')).rename('amp');
  return pct.addBands(amp).addBands(col.select(['B8', 'B11', 'NDRE']).median());
}

// ---------- 3. ANALYSIS ----------
var classifier = null;

function teaMap(y1, y2, geom) {
  var f = s2Features(y1, y2, geom);
  var tea;
  if (classifier) {
    tea = f.classify(classifier).eq(1);
  } else {
    // SCREENING RULE, NOT VALIDATED: evergreen, low-seasonality, low-slope, not forest
    var trees = dwYear(y2, geom).select('trees').mean();
    tea = f.select('NDVI_p10').gt(0.40)
      .and(f.select('NDVI_p90').gt(0.65))
      .and(f.select('amp').lt(0.40))
      .and(trees.lt(0.35))
      .and(slopeDeg.lt(8));
  }
  var lab = annualLabel(y2, geom);
  return tea.and(lab.neq(0)).and(lab.neq(6)).unmask(0).rename('tea');
}

function analyse(geom) {
  var labels = {};
  CFG.years.forEach(function(y) { labels[y] = annualLabel(y, geom); });

  function cropCount(yrs) {
    return ee.ImageCollection(yrs.map(function(y) { return labels[y].eq(4); })).sum();
  }
  var nBase = cropCount(CFG.baseYears);
  var nRec = cropCount(CFG.recentYears);
  var recent = ee.ImageCollection(CFG.recentYears.map(function(y) {
    return labels[y];
  })).mode();

  if (CFG.teaTraining) {
    var feats = s2Features(2025, 2026, geom);
    var samples = feats.sampleRegions({
      collection: CFG.teaTraining, properties: ['tea'], scale: 10, tileScale: 4
    }).randomColumn('r', 42);
    classifier = ee.Classifier.smileRandomForest(150).train(
      samples.filter(ee.Filter.lt('r', 0.7)), 'tea', feats.bandNames());
    var cm = samples.filter(ee.Filter.gte('r', 0.7))
      .classify(classifier).errorMatrix('tea', 'classification');
    print('Tea confusion matrix', cm, 'Overall accuracy', cm.accuracy(), 'Kappa', cm.kappa());
  }
  var teaOld = teaMap(2019, 2020, geom);
  var teaNew = teaMap(2025, 2026, geom);
  var teaChange = ee.Image(0)
    .where(teaOld.eq(1).and(teaNew.eq(0)), 1)
    .where(teaOld.eq(0).and(teaNew.eq(1)), 2)
    .where(teaOld.eq(1).and(teaNew.eq(1)), 3).selfMask().clip(geom);

  var base = nBase.gte(2);
  var gone = base.and(nRec.eq(0));
  var veg = recent.eq(1).or(recent.eq(2)).or(recent.eq(3)).or(recent.eq(5));
  var cls = ee.Image(0)
    .where(base.and(nRec.gte(2)), 1)
    .where(gone.and(veg), 2)
    .where(gone.and(recent.eq(6)), 3)
    .where(gone.and(recent.eq(0).or(recent.eq(7))), 4)
    .where(base.and(nRec.eq(1)), 5)
    .where(nBase.eq(0).and(nRec.gte(2)), 6)
    .where(gone.and(veg).and(teaNew.eq(1)), 7)
    .rename('class').selfMask().clip(geom);

  // Landsat trend 2014-2026: Theil-Sen slope and Mann-Kendall test
  var annual = [];
  for (var y = 2014; y <= 2026; y++) {
    annual.push(landsatNdvi(y, geom).addBands(ee.Image.constant(y).float().rename('year'))
      .select(['year', 'NDVI']).set('year', y));
  }
  var col = ee.ImageCollection(annual);
  var sen = col.reduce(ee.Reducer.sensSlope(), 4).select('slope').clip(geom);
  var mk = col.select('NDVI').reduce(ee.Reducer.kendallsCorrelation(1), 4)
    .rename(['tau', 'p']).clip(geom);

  return {labels: labels, cls: cls, base: base, teaChange: teaChange,
          sen: sen, sigSen: sen.updateMask(mk.select('p').lt(0.05))};
}

// ---------- 4. CLIENT-SIDE STATISTICS ----------
function median(a) {
  var s = a.slice().sort(function(x, y) { return x - y; });
  var m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function mean(a) { return a.reduce(function(s, v) { return s + v; }, 0) / a.length; }
function sd(a) {
  var m = mean(a);
  return Math.sqrt(a.reduce(function(s, v) { return s + (v - m) * (v - m); }, 0) / (a.length - 1));
}
function pearson(x, y) {
  var mx = mean(x), my = mean(y), sxy = 0, sxx = 0, syy = 0;
  x.forEach(function(v, i) {
    sxy += (v - mx) * (y[i] - my);
    sxx += (v - mx) * (v - mx);
    syy += (y[i] - my) * (y[i] - my);
  });
  return sxy / Math.sqrt(sxx * syy);
}
function normCdf(z) {
  var t = 1 / (1 + 0.2316419 * Math.abs(z));
  var d = 0.3989423 * Math.exp(-z * z / 2);
  var p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 +
          t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}
function trend(x, y) {
  var slopes = [], S = 0, n = y.length;
  for (var i = 0; i < n - 1; i++) {
    for (var j = i + 1; j < n; j++) {
      slopes.push((y[j] - y[i]) / (x[j] - x[i]));
      S += y[j] > y[i] ? 1 : (y[j] < y[i] ? -1 : 0);
    }
  }
  var v = n * (n - 1) * (2 * n + 5) / 18;
  var z = S === 0 ? 0 : (S - (S > 0 ? 1 : -1)) / Math.sqrt(v);
  return {slope: median(slopes), p: 2 * (1 - normCdf(Math.abs(z)))};
}

// ---------- 5. USER INTERFACE ----------
var map = ui.Map();
map.setOptions('HYBRID');
var results = ui.Panel({style: {width: '430px', padding: '8px'}});
var H = {fontWeight: 'bold', fontSize: '15px', color: '#1b4332', margin: '12px 8px 4px'};
var SMALL = {fontSize: '11px', color: '#555'};

var NAMES = ['Stable cropland', 'Abandonment candidate', 'Converted to built-up',
             'Converted to water/bare', 'Intermittent cropping', 'New cropland',
             'Cropland to possible tea'];
var COLORS = ['#f4d35e', '#d00000', '#6a4c93', '#1d78c1', '#f77f00', '#80b918', '#006d5b'];

function legend(title, names, colors) {
  var p = ui.Panel([ui.Label(title, {fontWeight: 'bold', fontSize: '12px'})]);
  names.forEach(function(n, i) {
    p.add(ui.Panel([
      ui.Label('', {backgroundColor: colors[i], padding: '7px', margin: '2px 6px 0 0'}),
      ui.Label(n, {fontSize: '11px', margin: '2px 0'})
    ], ui.Panel.Layout.flow('horizontal')));
  });
  return p;
}

function addCsv(rows, filename) {
  var fc = ee.FeatureCollection(rows.map(function(r) { return ee.Feature(null, r); }));
  var selectors = Object.keys(rows[0]);
  Export.table.toDrive({collection: fc, description: filename, folder: CFG.folder,
                        fileFormat: 'CSV', selectors: selectors});
  var link = ui.Label('Preparing ' + filename + ' ...', SMALL);
  results.add(link);
  fc.getDownloadURL('CSV', selectors, filename, function(url, err) {
    if (err) { link.setValue('CSV link failed, use the Tasks tab: ' + err); return; }
    link.setValue('⬇ Download ' + filename + '.csv').setUrl(url);
  });
}

function addChart(table, type, title, vTitle, colors) {
  results.add(ui.Chart(table).setChartType(type).setOptions({
    title: title, vAxis: {title: vTitle}, hAxis: {format: '####'},
    colors: colors, pointSize: 4, legend: {position: 'bottom'}
  }));
}

function run(name) {
  results.clear();
  map.layers().reset();
  var fc = AOIS[name];
  var geom = fc.geometry();
  var a = analyse(geom);
  map.centerObject(geom, name === 'Mechinagar Municipality' ? 12 : 11);

  map.addLayer(a.sen, {min: -0.02, max: 0.02, palette: ['b2182b', 'f7f7f7', '1a9850']},
               'NDVI Sen slope 2014-2026', false);
  map.addLayer(a.sigSen, {min: -0.02, max: 0.02, palette: ['b2182b', 'f7f7f7', '1a9850']},
               'NDVI slope, p < 0.05 only', false);
  map.addLayer(a.cls, {min: 1, max: 7, palette: COLORS}, 'Cropland change 2017-2026');
  map.addLayer(a.teaChange, {min: 1, max: 3, palette: ['e63946', '00b4d8', '2d6a4f']},
               'Tea screening change', false);
  map.addLayer(churenepal.style({color: 'brown', fillColor: '00000000'}), {}, 'Chure', false);
  map.addLayer(mechiriver.style({color: '00a6fb', fillColor: '00a6fb55'}), {}, 'Mechi rivers');
  map.addLayer(mechiwatershed.style({color: 'ffffff', fillColor: '00000000', width: 1}),
               {}, 'Mechi watershed');
  map.addLayer(fc.style({color: '000000', fillColor: '00000000', width: 2}), {}, name);

  var tag = name.split(' ').join('_');
  results.add(ui.Label(name, {fontSize: '18px', fontWeight: 'bold'}));
  timeSeries(geom, a, tag);
  zones(geom, a, tag);
  classAreas(geom, a, tag);
  mapExports(geom, fc, a, tag);
}

// A. Annual series, trends and rainfall
function timeSeries(geom, a, tag) {
  results.add(ui.Label('1. Annual trends', H));
  var wait = ui.Label('Computing annual series (can take a few minutes)...', SMALL);
  results.add(wait);
  var ha = ee.Image.pixelArea().divide(1e4);
  var areaBands = [], ndviBands = [], rainBands = [];
  CFG.years.forEach(function(y) {
    var l = a.labels[y];
    areaBands.push(ha.updateMask(l.eq(4)).rename('crop_' + y));
    areaBands.push(ha.updateMask(l.eq(1)).rename('tree_' + y));
    areaBands.push(ha.updateMask(l.eq(6)).rename('built_' + y));
    ndviBands.push(landsatNdvi(y, geom).updateMask(a.base).rename('ndvi_' + y));
    rainBands.push(ee.ImageCollection('UCSB-CHC/CHIRPS/V3/DAILY_RNL')
      .filterDate(y + '-06-01', y + '-10-01').sum().rename('rain_' + y));
  });
  function reduce(img, reducer, scale) {
    return img.reduceRegion({reducer: reducer, geometry: geom, scale: scale,
                             maxPixels: 1e10, tileScale: 4});
  }
  reduce(ee.Image.cat(areaBands), ee.Reducer.sum(), CFG.scale)
    .combine(reduce(ee.Image.cat(ndviBands), ee.Reducer.mean(), CFG.scale))
    .combine(reduce(ee.Image.cat(rainBands), ee.Reducer.mean(), 5566))
    .evaluate(function(v, err) {
      if (err) { wait.setValue('Time series failed: ' + err); return; }
      results.remove(wait);
      var rows = CFG.years.map(function(y) {
        return {year: y, cropland_ha: v['crop_' + y], tree_ha: v['tree_' + y],
                builtup_ha: v['built_' + y], cropland_ndvi: v['ndvi_' + y],
                monsoon_rain_mm: v['rain_' + y]};
      });
      function col(k) { return rows.map(function(r) { return r[k]; }); }
      function table(keys, heads) {
        return [['Year'].concat(heads)].concat(rows.map(function(r) {
          return [r.year].concat(keys.map(function(k) { return r[k]; }));
        }));
      }
      addChart(table(['cropland_ha', 'tree_ha', 'builtup_ha'], ['Cropland', 'Trees', 'Built-up']),
               'LineChart', 'Land cover area', 'ha', ['#e0a800', '#2d6a4f', '#6a4c93']);
      addChart(table(['cropland_ndvi'], ['NDVI']), 'LineChart',
               'Mean NDVI on baseline cropland', 'NDVI', ['#1a9850']);
      addChart(table(['monsoon_rain_mm'], ['Rain']), 'ColumnChart',
               'Monsoon rainfall (Jun-Sep, CHIRPS v3)', 'mm', ['#1d78c1']);
      var years = col('year');
      results.add(ui.Label('Theil-Sen slope and Mann-Kendall p (n = ' + years.length + ')',
                           {fontWeight: 'bold'}));
      ['cropland_ha', 'tree_ha', 'builtup_ha', 'cropland_ndvi', 'monsoon_rain_mm']
        .forEach(function(k) {
          var t = trend(years, col(k));
          results.add(ui.Label(k + ': ' + t.slope.toFixed(k === 'cropland_ndvi' ? 4 : 1) +
            ' per year, p = ' + t.p.toFixed(3) +
            (t.p < 0.05 ? ' (significant)' : ' (not significant)'), SMALL));
        });
      results.add(ui.Label('Pearson r, rainfall vs cropland area: ' +
        pearson(col('monsoon_rain_mm'), col('cropland_ha')).toFixed(2) +
        '; rainfall vs NDVI: ' +
        pearson(col('monsoon_rain_mm'), col('cropland_ndvi')).toFixed(2), SMALL));
      addCsv(rows, tag + '_annual_series');
    });
}

// B. Abandonment rate by slope, river distance and Chure
function zones(geom, a, tag) {
  results.add(ui.Label('2. Where is abandonment higher?', H));
  var panel = ui.Panel();
  results.add(panel);
  var ha = ee.Image.pixelArea().divide(1e4);
  var baseHa = ha.multiply(a.base).rename('base');
  var abHa = ha.multiply(a.cls.unmask(0).eq(2)).rename('ab');
  var dist = mechiriver.distance(2000).unmask(2000);
  var chure = ee.Image(0).byte().paint(churenepal, 1);
  var defs = [
    {title: 'Slope', img: ee.Image(0).where(slopeDeg.gte(3), 1).where(slopeDeg.gte(8), 2)
       .where(slopeDeg.gte(15), 3), labels: ['<3°', '3-8°', '8-15°', '>15°']},
    {title: 'Distance to Mechi river', img: ee.Image(0).where(dist.gte(250), 1)
       .where(dist.gte(500), 2).where(dist.gte(1000), 3),
       labels: ['<250 m', '250-500 m', '500-1000 m', '>1000 m']},
    {title: 'Chure', img: chure, labels: ['Outside Chure', 'Inside Chure']}
  ];
  defs.forEach(function(d) {
    var box = ui.Panel([ui.Label('Computing ' + d.title + '...', SMALL)]);
    panel.add(box);
    baseHa.addBands(abHa).addBands(d.img.rename('zone').toInt()).reduceRegion({
      reducer: ee.Reducer.sum().repeat(2).group({groupField: 2, groupName: 'zone'}),
      geometry: geom, scale: CFG.scale, maxPixels: 1e10, tileScale: 4
    }).evaluate(function(v, err) {
      box.clear();
      if (err) { box.add(ui.Label(d.title + ' failed: ' + err, SMALL)); return; }
      var table = [[d.title, 'Abandonment rate (%)']];
      var rows = v.groups.map(function(g) {
        var rate = g.sum[0] > 0 ? 100 * g.sum[1] / g.sum[0] : 0;
        table.push([d.labels[g.zone], rate]);
        return {factor: d.title, zone: d.labels[g.zone], baseline_cropland_ha: g.sum[0],
                abandoned_ha: g.sum[1], rate_pct: rate};
      });
      box.add(ui.Chart(table).setChartType('ColumnChart').setOptions({
        title: 'Abandonment rate by ' + d.title, colors: ['#d00000'],
        legend: {position: 'none'}, vAxis: {title: '%', minValue: 0}}));
      var csv = ee.FeatureCollection(rows.map(function(r) { return ee.Feature(null, r); }));
      var name = tag + '_by_' + d.title.split(' ').join('_');
      Export.table.toDrive({collection: csv, description: name,
                            folder: CFG.folder, fileFormat: 'CSV'});
      var link = ui.Label('CSV is in the Tasks tab: ' + name, SMALL);
      box.add(link);
      csv.getDownloadURL('CSV', null, name, function(url) {
        if (url) link.setValue('⬇ Download ' + name + '.csv').setUrl(url);
      });
    });
  });
}

// C. Area of each change class
function classAreas(geom, a, tag) {
  results.add(ui.Label('3. Change class areas', H));
  var box = ui.Panel([ui.Label('Computing...', SMALL)]);
  results.add(box);
  ee.Image.pixelArea().divide(1e4).addBands(a.cls).reduceRegion({
    reducer: ee.Reducer.sum().group({groupField: 1, groupName: 'class'}),
    geometry: geom, scale: CFG.scale, maxPixels: 1e10, tileScale: 4
  }).evaluate(function(v, err) {
    box.clear();
    if (err) { box.add(ui.Label('Failed: ' + err, SMALL)); return; }
    var table = [['Class', 'ha', {role: 'style'}]];
    var rows = v.groups.map(function(g) {
      var i = g['class'] - 1;
      table.push([NAMES[i], g.sum, COLORS[i]]);
      return {'class': NAMES[i], area_ha: g.sum};
    });
    box.add(ui.Chart(table).setChartType('BarChart')
      .setOptions({title: 'Area (ha)', legend: {position: 'none'}}));
    var csv = ee.FeatureCollection(rows.map(function(r) { return ee.Feature(null, r); }));
    Export.table.toDrive({collection: csv, description: tag + '_class_areas',
                          folder: CFG.folder, fileFormat: 'CSV'});
    var link = ui.Label('CSV is in the Tasks tab', SMALL);
    box.add(link);
    csv.getDownloadURL('CSV', null, tag + '_class_areas', function(url) {
      if (url) link.setValue('⬇ Download class areas CSV').setUrl(url);
    });
  });
}

// D. Map exports
function mapExports(geom, fc, a, tag) {
  results.add(ui.Label('4. Map downloads', H));
  var region = geom.bounds();
  var pretty = a.cls.visualize({min: 1, max: 7, palette: COLORS})
    .unmask(ee.Image([235, 235, 235]).clip(geom), false)
    .blend(mechiriver.style({color: '00a6fb', fillColor: '00a6fb55'}))
    .blend(fc.style({color: '000000', fillColor: '00000000', width: 2}));
  var png = ui.Label('Preparing PNG map...', SMALL);
  results.add(png);
  pretty.getThumbURL({region: region, dimensions: 1800, format: 'png'}, function(url, err) {
    if (err) { png.setValue('PNG failed, use the GeoTIFF: ' + err); return; }
    png.setValue('⬇ Open PNG map').setUrl(url);
  });
  [[a.cls.toByte(), '_change_classes', 10],
   [a.teaChange.toByte(), '_tea_change', 10],
   [a.sen.toFloat(), '_ndvi_sen_slope', 30]].forEach(function(e) {
    Export.image.toDrive({image: e[0], description: tag + e[1], folder: CFG.folder,
      region: geom, scale: e[2], crs: 'EPSG:32645', maxPixels: 1e10});
  });
  results.add(ui.Label('GeoTIFFs (UTM 45N) are in the Tasks tab for QGIS layouts.', SMALL));
}

// E. Municipality comparison for Jhapa
function municipal() {
  results.clear();
  results.add(ui.Label('Jhapa municipality comparison', H));
  var wait = ui.Label('Computing... if it times out, use the Tasks tab export.', SMALL);
  results.add(wait);
  var a = analyse(jhapaMun.geometry());
  var ha = ee.Image.pixelArea().divide(1e4);
  var img = ha.multiply(a.base).rename('base_ha')
    .addBands(ha.multiply(a.cls.unmask(0).eq(2)).rename('abandoned_ha'));
  var t = img.reduceRegions({collection: jhapaMun, reducer: ee.Reducer.sum(),
                             scale: CFG.scale, tileScale: 8});
  t = slopeDeg.reduceRegions({collection: t,
        reducer: ee.Reducer.mean().setOutputs(['slope_deg']), scale: 90, tileScale: 4})
    .map(function(f) {
      var rate = f.getNumber('abandoned_ha').divide(f.getNumber('base_ha').max(1)).multiply(100);
      var name = nameField ? f.get(nameField) : f.id();
      return ee.Feature(null, {municipality: name, base_ha: f.get('base_ha'),
        abandoned_ha: f.get('abandoned_ha'), rate_pct: rate, slope_deg: f.get('slope_deg')});
    }).sort('rate_pct', false);
  var cols = ['municipality', 'base_ha', 'abandoned_ha', 'rate_pct', 'slope_deg'];
  Export.table.toDrive({collection: t, description: 'Jhapa_municipal_abandonment',
    folder: CFG.folder, fileFormat: 'CSV', selectors: cols});
  t.evaluate(function(v, err) {
    if (err) { wait.setValue('Failed here, run the export in Tasks: ' + err); return; }
    results.remove(wait);
    var p = v.features.map(function(f) { return f.properties; });
    var rates = p.map(function(r) { return r.rate_pct; });
    addChart([['Municipality', 'Rate (%)']].concat(p.map(function(r) {
      return [String(r.municipality), r.rate_pct];
    })), 'BarChart', 'Abandonment rate', '', ['#d00000']);
    if (p.length > 2) {
      results.add(ui.Label('n = ' + p.length + ' | mean ' + mean(rates).toFixed(2) +
        '% | median ' + median(rates).toFixed(2) + '% | SD ' + sd(rates).toFixed(2) +
        ' | Pearson r (slope vs rate) ' +
        pearson(p.map(function(r) { return r.slope_deg; }), rates).toFixed(2), SMALL));
    }
    addCsv(p, 'Jhapa_municipal_table');
  });
}

var select = ui.Select({items: Object.keys(AOIS), value: 'Mechinagar Municipality',
                        style: {stretch: 'horizontal'}});
var controls = ui.Panel([
  ui.Label('Eastern Terai Land Change Explorer',
           {fontSize: '17px', fontWeight: 'bold', color: '#1b4332'}),
  ui.Label('Study area', {fontWeight: 'bold'}),
  select,
  ui.Button({label: '▶ Run analysis', style: {stretch: 'horizontal'},
             onClick: function() { run(select.getValue()); }}),
  ui.Button({label: 'Compare Jhapa municipalities', style: {stretch: 'horizontal'},
             onClick: municipal}),
  legend('Cropland change', NAMES, COLORS),
  legend('Tea screening', ['Lost', 'Gained', 'Persistent'], ['#e63946', '#00b4d8', '#2d6a4f']),
  legend('NDVI trend', ['Declining', 'Stable', 'Increasing'], ['#b2182b', '#f7f7f7', '#1a9850']),
  ui.Label('Candidates come from satellite classification and need field validation. ' +
           'Tea layer is a rule-based screen unless training points are supplied.', SMALL)
], null, {width: '270px', padding: '8px'});

ui.root.setLayout(ui.Panel.Layout.flow('horizontal'));
ui.root.widgets().reset([controls, map, results]);
run('Mechinagar Municipality');
