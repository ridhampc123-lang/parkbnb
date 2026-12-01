import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';

// Load .env.local
const envFile = path.resolve(process.cwd(), '.env.local');
if (fs.existsSync(envFile)) {
  const content = fs.readFileSync(envFile, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [k, ...v] = trimmed.split('=');
    if (k && !process.env[k]) {
      process.env[k] = v.join('=');
    }
  }
}

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;

if (!url || !key) {
  console.error('Missing Supabase credentials in environment.');
  process.exit(1);
}

const supabase = createClient(url, key);

async function run() {
  console.log('Connecting to Supabase at:', url);

  // 1. Ensure canonical Indian cities exist in cities table
  const CANONICAL_CITIES = [
    { name: 'Ahmedabad', state: 'Gujarat', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Surat', state: 'Gujarat', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Vadodara', state: 'Gujarat', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Rajkot', state: 'Gujarat', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Gandhinagar', state: 'Gujarat', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Mumbai', state: 'Maharashtra', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Pune', state: 'Maharashtra', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Delhi NCR', state: 'Delhi', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Bengaluru', state: 'Karnataka', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Hyderabad', state: 'Telangana', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Chennai', state: 'Tamil Nadu', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Kolkata', state: 'West Bengal', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Jaipur', state: 'Rajasthan', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Lucknow', state: 'Uttar Pradesh', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
    { name: 'Indore', state: 'Madhya Pradesh', country: 'India', timezone: 'Asia/Kolkata', is_active: true },
  ];

  const { data: existingCities, error: fetchErr } = await supabase.from('cities').select('*');
  if (fetchErr) {
    console.error('Error fetching cities:', fetchErr);
  } else {
    console.log(`Found ${existingCities?.length || 0} existing cities in Supabase.`);
    for (const city of CANONICAL_CITIES) {
      const match = existingCities?.find(c => c.name.toLowerCase() === city.name.toLowerCase());
      if (!match) {
        const { data: inserted, error: insErr } = await supabase.from('cities').insert(city).select();
        if (insErr) {
          console.warn(`Failed to insert ${city.name}:`, insErr.message);
        } else {
          console.log(`✓ Inserted city: ${city.name} (${city.state})`);
        }
      } else {
        console.log(`  City already exists: ${city.name} [ID: ${match.id}]`);
      }
    }
  }

  // 2. Refresh cities list
  const { data: allCities } = await supabase.from('cities').select('*');
  const cityMap = new Map();
  allCities?.forEach(c => cityMap.set(c.name.toLowerCase(), c.id));

  // 3. Ensure service_areas (localities) exist for key cities
  const CANONICAL_AREAS = [
    // Ahmedabad
    { cityName: 'Ahmedabad', name: 'Bodakdev', postal_codes: ['380054'], lat: 23.0338, lng: 72.5150 },
    { cityName: 'Ahmedabad', name: 'Vastrapur', postal_codes: ['380015'], lat: 23.0304, lng: 72.5298 },
    { cityName: 'Ahmedabad', name: 'Satellite', postal_codes: ['380015'], lat: 23.0270, lng: 72.5120 },
    { cityName: 'Ahmedabad', name: 'Prahlad Nagar', postal_codes: ['380015'], lat: 23.0124, lng: 72.5085 },
    { cityName: 'Ahmedabad', name: 'SG Highway', postal_codes: ['380054'], lat: 23.0504, lng: 72.5085 },
    { cityName: 'Ahmedabad', name: 'Thaltej', postal_codes: ['380059'], lat: 23.0504, lng: 72.5085 },
    { cityName: 'Ahmedabad', name: 'Navrangpura', postal_codes: ['380009'], lat: 23.0365, lng: 72.5612 },
    { cityName: 'Ahmedabad', name: 'Sindhu Bhavan Road', postal_codes: ['380054'], lat: 23.0450, lng: 72.5080 },
    { cityName: 'Ahmedabad', name: 'Bopal', postal_codes: ['380058'], lat: 23.0330, lng: 72.4630 },

    // Surat
    { cityName: 'Surat', name: 'Vesu', postal_codes: ['395007'], lat: 21.1418, lng: 72.7709 },
    { cityName: 'Surat', name: 'Adajan', postal_codes: ['395009'], lat: 21.1926, lng: 72.7997 },
    { cityName: 'Surat', name: 'Piplod', postal_codes: ['395007'], lat: 21.1558, lng: 72.7749 },
    { cityName: 'Surat', name: 'Pal', postal_codes: ['395009'], lat: 21.1890, lng: 72.7750 },
    { cityName: 'Surat', name: 'Ghod Dod Road', postal_codes: ['395001'], lat: 21.1760, lng: 72.8050 },
    { cityName: 'Surat', name: 'Athwa Lines', postal_codes: ['395001'], lat: 21.1680, lng: 72.8030 },
    { cityName: 'Surat', name: 'Varachha', postal_codes: ['395006'], lat: 21.2170, lng: 72.8550 },

    // Vadodara
    { cityName: 'Vadodara', name: 'Alkapuri', postal_codes: ['390007'], lat: 22.3100, lng: 73.1700 },
    { cityName: 'Vadodara', name: 'Sayajigunj', postal_codes: ['390005'], lat: 22.3120, lng: 73.1850 },
    { cityName: 'Vadodara', name: 'Akota', postal_codes: ['390020'], lat: 22.2980, lng: 73.1750 },

    // Mumbai
    { cityName: 'Mumbai', name: 'Bandra Kurla Complex (BKC)', postal_codes: ['400051'], lat: 19.0657, lng: 72.8687 },
    { cityName: 'Mumbai', name: 'Andheri East', postal_codes: ['400069'], lat: 19.1170, lng: 72.8630 },
    { cityName: 'Mumbai', name: 'Lower Parel', postal_codes: ['400013'], lat: 18.9950, lng: 72.8300 },
    { cityName: 'Mumbai', name: 'Powai', postal_codes: ['400076'], lat: 19.1197, lng: 72.9051 },

    // Delhi NCR
    { cityName: 'Delhi NCR', name: 'Connaught Place', postal_codes: ['110001'], lat: 28.6315, lng: 77.2167 },
    { cityName: 'Delhi NCR', name: 'Gurgaon Cyber City', postal_codes: ['122002'], lat: 28.4950, lng: 77.0895 },
    { cityName: 'Delhi NCR', name: 'Noida Sector 18', postal_codes: ['201301'], lat: 28.5708, lng: 77.3271 },

    // Bengaluru
    { cityName: 'Bengaluru', name: 'Koramangala', postal_codes: ['560034'], lat: 12.9352, lng: 77.6245 },
    { cityName: 'Bengaluru', name: 'Whitefield', postal_codes: ['560066'], lat: 12.9698, lng: 77.7500 },
    { cityName: 'Bengaluru', name: 'Indiranagar', postal_codes: ['560038'], lat: 12.9784, lng: 77.6408 },
  ];

  const { data: existingAreas } = await supabase.from('service_areas').select('*');
  console.log(`Found ${existingAreas?.length || 0} existing service areas in Supabase.`);

  for (const area of CANONICAL_AREAS) {
    const cityId = cityMap.get(area.cityName.toLowerCase());
    if (!cityId) continue;
    const match = existingAreas?.find(a => a.name.toLowerCase() === area.name.toLowerCase() && a.city_id === cityId);
    if (!match) {
      const { data: insArea, error: insAreaErr } = await supabase.from('service_areas').insert({
        city_id: cityId,
        name: area.name,
        postal_codes: area.postal_codes,
        latitude: area.lat,
        longitude: area.lng,
        is_active: true,
      }).select();
      if (!insAreaErr) {
        console.log(`✓ Inserted area: ${area.name} (${area.cityName})`);
      } else {
        console.warn(`Failed to insert area ${area.name}:`, insAreaErr.message);
      }
    }
  }

  console.log('\n✅ Supabase location seeding complete!');
}

run().catch(console.error);
