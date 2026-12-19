'use client';

import { useEffect, useMemo, useRef, useCallback } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { LocateFixed, MapPin } from 'lucide-react';
import { ParkingSpace } from '@/types/database';

export interface MapParkingSpace extends ParkingSpace {
  distanceKm?: number;
  distanceText?: string;
  walkingTimeMinutes?: number;
}

interface ParkingLeafletMapProps {
  spaces: MapParkingSpace[];
  availabilityMap?: Record<string, boolean>;
  selectedSpaceId: string | null;
  onSelectSpace?: (spaceId: string) => void;
  customerCoords?: { lat: number; lng: number } | null;
  fallbackCenter: { lat: number; lng: number };
  buildDetailHref: (spaceId: string) => string;
  isNonCustomerSignedIn?: boolean;
  onNavigate?: (href: string) => void;
  visible?: boolean;
  headerTitle: string;
  headerBadge: string;
  disclaimer?: string;
  minHeightClass?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidCoord(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

interface ResolvedSpacePoint {
  space: MapParkingSpace;
  lat: number;
  lng: number;
  isApproximate: boolean;
}

/**
 * Resolves real lat/lng from property coordinates and spreads out identical
 * building coordinates slightly (~30m) so overlapping bays stay individually clickable.
 */
function resolveSpaceCoordinates(
  spaces: MapParkingSpace[],
  fallbackCenter: { lat: number; lng: number }
): ResolvedSpacePoint[] {
  const seenCounts = new Map<string, number>();

  return spaces.map((space, idx) => {
    const rawLat = space.property?.latitude;
    const rawLng = space.property?.longitude;
    const hasRealCoords = isValidCoord(rawLat, rawLng);

    const baseLat = hasRealCoords ? (rawLat as number) : fallbackCenter.lat;
    const baseLng = hasRealCoords ? (rawLng as number) : fallbackCenter.lng;

    const key = `${baseLat.toFixed(5)},${baseLng.toFixed(5)}`;
    const collisionIndex = seenCounts.get(key) ?? 0;
    seenCounts.set(key, collisionIndex + 1);

    let lat = baseLat;
    let lng = baseLng;

    if (!hasRealCoords) {
      const angle = (idx * 137.5 * Math.PI) / 180;
      const radius = 0.004 + (idx % 5) * 0.0015;
      lat = baseLat + Math.sin(angle) * radius;
      lng = baseLng + Math.cos(angle) * radius;
    } else if (collisionIndex > 0) {
      const angle = (collisionIndex * 2.1) % (Math.PI * 2);
      const radius = 0.00035 * Math.ceil(collisionIndex / 4);
      lat = baseLat + Math.sin(angle) * radius;
      lng = baseLng + Math.cos(angle) * radius;
    }

    return {
      space,
      lat,
      lng,
      isApproximate: !hasRealCoords,
    };
  });
}

export function ParkingLeafletMap({
  spaces,
  availabilityMap = {},
  selectedSpaceId,
  onSelectSpace,
  customerCoords,
  fallbackCenter,
  buildDetailHref,
  isNonCustomerSignedIn = false,
  onNavigate,
  visible = true,
  headerTitle,
  headerBadge,
  disclaimer = 'Exact residential gate pins and clearance access codes are revealed upon confirmed booking to protect host privacy.',
  minHeightClass = 'min-h-[500px]',
}: ParkingLeafletMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const markerMapRef = useRef<Map<string, L.Marker>>(new Map());
  const customerLayerRef = useRef<L.LayerGroup | null>(null);
  const lastFittedKeyRef = useRef<string>('');

  const resolvedPoints = useMemo(
    () => resolveSpaceCoordinates(spaces, fallbackCenter),
    [spaces, fallbackCenter]
  );

  const fitMapToContent = useCallback(
    (animate = true) => {
      const map = mapRef.current;
      if (!map) return;

      const latLngs: L.LatLngExpression[] = resolvedPoints.map((p) => [p.lat, p.lng]);
      if (customerCoords && isValidCoord(customerCoords.lat, customerCoords.lng)) {
        latLngs.push([customerCoords.lat, customerCoords.lng]);
      }

      if (latLngs.length === 0) {
        map.setView([fallbackCenter.lat, fallbackCenter.lng], 12, { animate });
        return;
      }

      if (latLngs.length === 1) {
        map.setView(latLngs[0], 14, { animate });
        return;
      }

      const bounds = L.latLngBounds(latLngs);
      map.fitBounds(bounds, {
        padding: [56, 56],
        maxZoom: 15,
        animate,
      });
    },
    [resolvedPoints, customerCoords, fallbackCenter.lat, fallbackCenter.lng]
  );

  // Initialize Leaflet map once on mount
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [fallbackCenter.lat, fallbackCenter.lng],
      zoom: 12,
      zoomControl: false,
      attributionControl: true,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    // Free OpenStreetMap standard tiles (zero API key required)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(map);

    const markersLayer = L.layerGroup().addTo(map);
    const customerLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    markersLayerRef.current = markersLayer;
    customerLayerRef.current = customerLayer;

    // Handle SPA navigation clicks from inside Leaflet popup links
    const handlePopupClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest('a[data-parkbnb-nav="1"]') as HTMLAnchorElement | null;
      if (target && onNavigate) {
        const href = target.getAttribute('href');
        if (href) {
          e.preventDefault();
          onNavigate(href);
        }
      }
    };
    el.addEventListener('click', handlePopupClick);

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      el.removeEventListener('click', handlePopupClick);
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
      customerLayerRef.current = null;
      markerMapRef.current.clear();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-measure container when mobile tab switches from hidden to visible
  useEffect(() => {
    if (!visible || !mapRef.current) return;
    const t = setTimeout(() => {
      mapRef.current?.invalidateSize({ animate: false });
    }, 60);
    return () => clearTimeout(t);
  }, [visible]);

  const makeMarkerIcon = useCallback(
    (hourlyRate: number, isOccupied: boolean, isSelected: boolean) => {
      const pillClasses = isOccupied
        ? 'bg-red-700 text-white border-white/90'
        : isSelected
          ? 'bg-slate-900 text-white border-emerald-400 scale-110 ring-2 ring-emerald-500/40'
          : 'bg-[#176B5B] text-white border-white hover:scale-105';

      return L.divIcon({
        className: 'parkbnb-leaflet-pin',
        html: `<div class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold shadow-md border-2 whitespace-nowrap transition-transform ${pillClasses}">
          <span>₹${Number(hourlyRate || 0)}</span>${isOccupied ? '<span class="text-[9px] font-normal opacity-90">(Booked)</span>' : ''}
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [24, 14],
        popupAnchor: [0, -14],
      });
    },
    []
  );

  // Render parking space markers and popups whenever data or availability changes
  useEffect(() => {
    const map = mapRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    markerMapRef.current.clear();

    resolvedPoints.forEach(({ space, lat, lng }) => {
      const isOccupied = availabilityMap[space.id] === false;
      const isSelected = selectedSpaceId === space.id;
      const href = buildDetailHref(space.id);

      const icon = makeMarkerIcon(space.hourly_rate, isOccupied, isSelected);

      const ctaLabel = isNonCustomerSignedIn
        ? 'View Details'
        : isOccupied
          ? 'Occupied (View)'
          : 'Book Slot';

      const ctaBg = isOccupied
        ? 'background-color:#d97706;'
        : 'background-color:#176B5B;';

      const popupHtml = `
        <div style="min-width:210px;max-width:250px;font-family:inherit;">
          <div style="font-weight:700;font-size:13px;color:#172033;line-height:1.3;">${escapeHtml(space.title)}</div>
          <div style="font-size:11px;color:#667085;margin-top:2px;">
            ${escapeHtml(space.property?.area || '')}${space.property?.city ? `, ${escapeHtml(space.property.city)}` : ''}
          </div>
          ${
            isOccupied
              ? '<div style="font-size:11px;color:#dc2626;font-weight:700;margin-top:4px;">⚠️ Reserved for selected hours</div>'
              : '<div style="font-size:11px;color:#16865B;font-weight:600;margin-top:4px;">✓ Available for selected hours</div>'
          }
          ${
            space.distanceText
              ? `<div style="font-size:11px;color:#2563eb;font-weight:700;margin-top:3px;">📍 ${escapeHtml(space.distanceText)} away (~${space.walkingTimeMinutes ?? 0}m walk)</div>`
              : ''
          }
          <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;padding-top:8px;border-top:1px solid #e3e8ef;">
            <span style="font-weight:800;font-size:13px;color:#176B5B;">₹${Number(space.hourly_rate || 0)} / hr</span>
            <a
              href="${escapeHtml(href)}"
              data-parkbnb-nav="1"
              style="${ctaBg}color:#ffffff;padding:6px 10px;border-radius:8px;font-size:11px;font-weight:700;text-decoration:none;display:inline-block;"
            >${escapeHtml(ctaLabel)}</a>
          </div>
        </div>
      `;

      const marker = L.marker([lat, lng], {
        icon,
        zIndexOffset: isSelected ? 1000 : isOccupied ? 50 : 200,
      });

      marker.bindPopup(popupHtml, {
        closeButton: true,
        autoPan: true,
        autoPanPaddingTopLeft: L.point(20, 68),
        autoPanPaddingBottomRight: L.point(20, 60),
      });

      marker.on('click', () => {
        onSelectSpace?.(space.id);
      });

      marker.addTo(layer);
      markerMapRef.current.set(space.id, marker);
    });

    // Auto-fit bounds only when the set of visible coordinates or fallback center changes
    const fitKey = [
      fallbackCenter.lat.toFixed(4),
      fallbackCenter.lng.toFixed(4),
      customerCoords ? `${customerCoords.lat.toFixed(4)},${customerCoords.lng.toFixed(4)}` : 'nogps',
      resolvedPoints.map((p) => `${p.space.id}:${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|'),
    ].join('::');

    if (lastFittedKeyRef.current !== fitKey) {
      lastFittedKeyRef.current = fitKey;
      fitMapToContent(false);
    }
  }, [
    resolvedPoints,
    availabilityMap,
    buildDetailHref,
    isNonCustomerSignedIn,
    onSelectSpace,
    customerCoords,
    fallbackCenter.lat,
    fallbackCenter.lng,
    fitMapToContent,
    makeMarkerIcon,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  // Update active marker styling in-place without closing an open Leaflet popup
  useEffect(() => {
    resolvedPoints.forEach(({ space }) => {
      const marker = markerMapRef.current.get(space.id);
      if (!marker) return;
      const isOccupied = availabilityMap[space.id] === false;
      const isSelected = selectedSpaceId === space.id;
      marker.setIcon(makeMarkerIcon(space.hourly_rate, isOccupied, isSelected));
      marker.setZIndexOffset(isSelected ? 1000 : isOccupied ? 50 : 200);
    });
  }, [selectedSpaceId, resolvedPoints, availabilityMap, makeMarkerIcon]);

  // Render pulsing customer GPS marker when active
  useEffect(() => {
    const layer = customerLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (customerCoords && isValidCoord(customerCoords.lat, customerCoords.lng)) {
      const gpsIcon = L.divIcon({
        className: 'parkbnb-gps-pin',
        html: `<div class="relative flex items-center justify-center">
          <span class="w-8 h-8 rounded-full bg-blue-500/30 animate-ping absolute"></span>
          <div class="px-2 py-0.5 rounded-full bg-blue-600 text-white text-[10px] font-bold shadow-lg border-2 border-white whitespace-nowrap">
            You are here
          </div>
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [38, 12],
      });

      L.marker([customerCoords.lat, customerCoords.lng], {
        icon: gpsIcon,
        zIndexOffset: 1200,
        interactive: false,
      }).addTo(layer);
    }
  }, [customerCoords]);

  return (
    <div className={`h-full w-full rounded-card overflow-hidden bg-slate-100 border border-border relative ${minHeightClass}`}>
      {/* Real Free OpenStreetMap Canvas (isolated stacking context so Leaflet panes stay inside) */}
      <div ref={containerRef} className={`w-full h-full ${minHeightClass} relative z-0 isolate`} />

      {/* Map Header Overlay */}
      <div className="absolute top-3 left-3 right-3 bg-white/95 backdrop-blur px-3 py-2 rounded-control border border-border shadow-xs flex items-center justify-between gap-2 text-xs z-20 pointer-events-auto">
        <span className="font-semibold text-foreground flex items-center gap-1.5 truncate">
          <MapPin className="w-4 h-4 text-primary shrink-0" />
          <span className="truncate">{headerTitle}</span>
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-muted-foreground font-mono">{headerBadge}</span>
          <button
            type="button"
            onClick={() => fitMapToContent(true)}
            title="Re-center map on all visible parking spots"
            className="p-1 rounded hover:bg-surface-muted text-primary transition-colors"
            aria-label="Fit all pins"
          >
            <LocateFixed className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Map Disclaimer (Positioned left of bottom-right zoom controls) */}
      {disclaimer && (
        <div className="absolute bottom-3 left-3 right-14 bg-white/95 backdrop-blur px-2.5 py-2 rounded-control border border-border text-[10px] sm:text-[11px] text-muted-foreground text-center z-20 pointer-events-auto shadow-xs">
          {disclaimer}
        </div>
      )}
    </div>
  );
}
