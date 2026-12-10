#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const API = 'https://api.warframe.market';
const HEADERS = {
  Language: 'en',
  Platform: 'pc',
  Accept: 'application/json',
  'User-Agent': 'WarFarmer/0.1 (personal market reader)',
};
const CACHE_FILE = path.join(__dirname, 'cache.json');
const REQ_INTERVAL_MS = 400; // API rate limit: ~3 req/s

let nextReq = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wfm(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = Date.now();
    const scheduled = Math.max(now, nextReq);
    nextReq = scheduled + REQ_INTERVAL_MS;
    const wait = scheduled - now;
    if (wait > 0) await sleep(wait);

    try {
      const res = await fetch(API + url, { headers: HEADERS });
      if (res.status === 429) {
        console.log(`  Rate limited, waiting ${2000 * (attempt + 1)}ms...`);
        await sleep(2000 * (attempt + 1));
        continue;
      }
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`${url} -> ${res.status}`);
      return res.json();
    } catch (error) {
      if (attempt === 3) throw error;
      console.log(`  Request failed, retrying... (attempt ${attempt + 1}/4)`);
      await sleep(1000 * (attempt + 1));
    }
  }
  throw new Error(`${url} rate limited after 4 attempts`);
}

function toBuckets(json) {
  const rows = (json && json.payload && json.payload.statistics_closed['48hours']) || [];
  return rows.map((r) => ({
    t: r.datetime,
    volume: r.volume,
    avg: r.avg_price,
    min: r.min_price,
    max: r.max_price,
    rank: r.mod_rank ?? null,
  }));
}

async function fetchAllItems() {
  console.log('Fetching all items from Warframe Market API...');
  const data = await wfm('/v2/items');
  if (!data || !data.data) {
    throw new Error('Failed to fetch items');
  }

  const items = data.data.map((i) => ({
    slug: i.slug,
    name: i.i18n.en.name,
    thumb: i.i18n.en.thumb,
    icon: i.i18n.en.icon,
    tags: i.tags || [],
    gameRef: i.gameRef,
  }));

  console.log(`✓ Fetched ${items.length} items`);
  return items;
}

async function fetchAllStats(items) {
  console.log(`\nFetching market statistics for ${items.length} items...`);
  const stats = {};
  let success = 0;
  let failed = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    try {
      const data = await wfm(`/v1/items/${item.slug}/statistics`);
      if (data && data.payload) {
        stats[item.slug] = {
          fetchedAt: Date.now(),
          buckets: toBuckets(data),
        };
        success++;
      } else {
        failed++;
      }

      // Progress indicator every 100 items
      if ((i + 1) % 100 === 0) {
        const percent = Math.round(((i + 1) / items.length) * 100);
        process.stdout.write(`\r  Progress: ${i + 1}/${items.length} (${percent}%)`);
      }
    } catch (error) {
      failed++;
      if ((i + 1) % 500 === 0) {
        console.error(`\n  Error fetching stats for ${item.slug}: ${error.message}`);
      }
    }
  }

  process.stdout.write('\r'); // Clear progress line
  console.log(`✓ Fetched statistics for ${success} items (${failed} failed)`);
  return stats;
}

async function main() {
  try {
    console.log('╔════════════════════════════════════════════════╗');
    console.log('║  WARFRAME MARKET CACHE UPDATER                 ║');
    console.log('╚════════════════════════════════════════════════╝\n');

    const startTime = Date.now();

    // Fetch all data from API
    const items = await fetchAllItems();
    const stats = await fetchAllStats(items);

    // Create new cache object
    const newCache = {
      items,
      stats,
      drops: {}, // Will be populated by server's refreshDrops function
      wikiLinks: {}, // Will be populated by server's wiki refresh
    };

    // Save to cache.json
    console.log('\nSaving cache.json...');
    fs.writeFileSync(CACHE_FILE, JSON.stringify(newCache, null, 2));

    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    const fileSize = (fs.statSync(CACHE_FILE).size / 1024 / 1024).toFixed(2);

    console.log('\n╔════════════════════════════════════════════════╗');
    console.log('║  ✓ CACHE UPDATE COMPLETE                       ║');
    console.log('╚════════════════════════════════════════════════╝');
    console.log(`\nSummary:`);
    console.log(`  Total items: ${items.length}`);
    console.log(`  Items with stats: ${Object.keys(stats).length}`);
    console.log(`  Cache file size: ${fileSize} MB`);
    console.log(`  Time taken: ${duration}s`);

    // Show sample of updated data
    const sampleItems = items.slice(0, 5);
    console.log(`\nSample items in cache:`);
    sampleItems.forEach((item) => {
      const stat = stats[item.slug];
      if (stat) {
        console.log(`  - ${item.name}: ${stat.buckets.length} data points`);
      }
    });

    // Check for specific items
    console.log(`\nSearching for Sensate items...`);
    const sensateItems = items.filter((i) => i.slug.includes('sensate'));
    if (sensateItems.length > 0) {
      console.log(`  Found ${sensateItems.length} sensate items:`);
      sensateItems.forEach((item) => {
        const stat = stats[item.slug];
        if (stat) {
          const volume = stat.buckets.reduce((a, x) => a + x.volume, 0);
          const avg = volume
            ? stat.buckets.reduce((a, x) => a + x.avg * x.volume, 0) / volume
            : null;
          console.log(
            `    ✓ ${item.slug}: avg=${avg?.toFixed(2) || 'N/A'}, volume=${volume}`
          );
        }
      });
    } else {
      console.log(`  ⚠ No sensate items found`);
    }

    console.log('\n✓ Cache is ready for server use!');
  } catch (error) {
    console.error('\n✗ Error:', error.message);
    process.exit(1);
  }
}

main();
