import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Crosshair, Layers, LocateFixed, Minus, Plus } from 'lucide-react';
import panamaAdm0 from '../data/panama-adm0.json';
import panamaAdm1 from '../data/panama-adm1.json';
import {
  computeClusterSquareCells,
  isOperationalStationStatus,
  resolveClusterVisualState,
} from '../lib/detectionCluster';
import {
  formatCoordLat,
  formatCoordLon,
  normalizeProvinceName,
  PANAMA_CENTER,
} from '../lib/geoPanama';
import { formatMagnitude } from '../lib/magnitudeFormat';
import { getRenderablePreviousRelocations } from '../lib/relocationHistory';
import { computePanamaShakeMap } from '../lib/shakeMapMmi';
import { formatPanamaDateTime, formatUtcTime } from '../lib/timePanama';
import {
  computeEpicenterCameraZoom,
  computeEventWaveLifecycle,
  evaluateLiveWaveEligibility,
} from '../lib/wavePropagation';
import type {
  AppSettings,
  DetectionResult,
  EarlyCandidateEvent,
  MapBorderTheme,
  MapStyleId,
  SeismicEvent,
  SeismicStation,
} from '../types/seismic';

interface PanamaMapProps {
  events: SeismicEvent[];
  stations: SeismicStation[];
  clusterReferenceStations?: SeismicStation[];
  selectedEvent: SeismicEvent | null;
  selectedStation: SeismicStation | null;
  onSelectEvent: (ev: SeismicEvent) => void;
  onSelectStation: (sta: SeismicStation) => void;
  layers: AppSettings['mapLayers'];
  onToggleLayer: (layer: keyof AppSettings['mapLayers']) => void;
  mapStyle?: MapStyleId;
  borderTheme?: MapBorderTheme;
  onChangeMapStyle?: (style: MapStyleId) => void;
  onChangeBorderTheme?: (theme: MapBorderTheme) => void;
  waveState: {
    pRadiusKm: number;
    sRadiusKm: number;
    pFrontActive: boolean;
    sFrontActive: boolean;
    elapsedSec: number;
  };
  wavePlaying?: boolean;
  waveIsReplay?: boolean;
  autoFollowWaves?: boolean;
  vpKmS?: number;
  vsKmS?: number;
  detections?: DetectionResult[];
  earlyCandidates?: EarlyCandidateEvent[];
  clusterMinStations?: number;
  clusterBoxPreviewNonce?: number;
  colors: AppSettings['colors'];
  heightClass?: string;
}

const GEOGRAPHIC_LABELS: Array<{ name: string; lat: number; lon: number; kind: 'sea' | 'land' }> = [
  { name: 'Mar Caribe', lat: 9.72, lon: -80.35, kind: 'sea' },
  { name: 'Golfo de Panamá', lat: 8.15, lon: -79.35, kind: 'sea' },
  { name: 'Golfo de Chiriquí', lat: 7.72, lon: -82.25, kind: 'sea' },
  { name: 'Península de Azuero', lat: 7.22, lon: -80.52, kind: 'land' },
  { name: 'Isla Coiba', lat: 7.38, lon: -81.75, kind: 'land' },
  { name: 'Arch. de las Perlas', lat: 8.48, lon: -78.75, kind: 'land' },
  { name: 'Bocas del Toro', lat: 9.52, lon: -82.42, kind: 'land' },
  { name: 'Volcán Barú', lat: 8.95, lon: -82.68, kind: 'land' },
  { name: 'Canal de Panamá', lat: 9.28, lon: -79.72, kind: 'land' },
  { name: 'Darién', lat: 8.05, lon: -77.78, kind: 'land' },
];

function stationColor(status: SeismicStation['availabilityStatus']): string {
  switch (status) {
    case 'transmision_confirmada':
      return '#22c55e';
    case 'retrasada':
      return '#eab308';
    case 'no_disponible':
      return '#ef4444';
    default:
      return '#ef4444';
  }
}

function stationStatusLabel(status: SeismicStation['availabilityStatus']): string {
  switch (status) {
    case 'transmision_confirmada':
      return 'Transmisión activa confirmada';
    case 'retrasada':
      return 'Transmisión retrasada';
    case 'no_disponible':
      return 'Offline / Época finalizada';
    default:
      return 'Estado desconocido';
  }
}

const MAP_STYLE_OPTIONS: Array<{ id: MapStyleId; label: string }> = [
  { id: 'marino', label: 'Marino' },
  { id: 'negro', label: 'Negro' },
  { id: 'gris', label: 'Gris' },
  { id: 'blanco', label: 'Blanco' },
  { id: 'satelite', label: 'Satélite' },
];

const BORDER_THEME_OPTIONS: Array<{ id: MapBorderTheme; label: string; swatch: string }> = [
  { id: 'azul', label: 'Azul', swatch: '#5c9fd1' },
  { id: 'blanco', label: 'Blanco', swatch: '#ffffff' },
  { id: 'negro', label: 'Negro', swatch: '#090d14' },
];

function getMapPalette(style: MapStyleId, border: MapBorderTheme, reliefLayerOn: boolean) {
  const showSat = style === 'satelite' || reliefLayerOn;
  const gridColors: Record<MapStyleId, string> = {
    marino: '#143254',
    negro: '#1b2230',
    gris: '#3b4554',
    blanco: '#c2d0df',
    satelite: '#1d4469',
  };
  const coastColors: Record<MapStyleId, string> = {
    marino: '#286094',
    negro: '#2b3547',
    gris: '#64748b',
    blanco: '#94a3b8',
    satelite: '#38bdf8',
  };
  const landPalette: Record<MapStyleId, { province: string; comarca: string }> = {
    marino: { province: '#15334e', comarca: '#1a3b58' },
    negro: { province: '#11161f', comarca: '#18202c' },
    gris: { province: '#3c4654', comarca: '#4b5563' },
    blanco: { province: '#ffffff', comarca: '#f1f5f9' },
    satelite: { province: 'transparent', comarca: 'transparent' },
  };
  const borderPalette: Record<MapBorderTheme, { visible: string; subtle: string }> = {
    azul: { visible: '#5c9fd1', subtle: '#2c5377' },
    blanco: { visible: '#ffffff', subtle: '#cbd5e1' },
    negro: { visible: '#070b12', subtle: '#334155' },
  };
  const labelColors: Record<MapStyleId, { sea: string; land: string }> = {
    marino: { sea: 'rgba(135,190,242,0.72)', land: 'rgba(226,232,240,0.58)' },
    negro: { sea: 'rgba(148,163,184,0.65)', land: 'rgba(226,232,240,0.62)' },
    gris: { sea: 'rgba(203,213,225,0.75)', land: 'rgba(241,245,249,0.72)' },
    blanco: { sea: 'rgba(30,64,115,0.78)', land: 'rgba(15,23,42,0.78)' },
    satelite: { sea: 'rgba(186,230,253,0.85)', land: 'rgba(248,250,252,0.82)' },
  };

  return {
    showSat,
    satOpacity: style === 'satelite' ? 0.85 : 0.56,
    gridColor: gridColors[style],
    coastColor: coastColors[style],
    land: landPalette[style],
    border: borderPalette[border],
    label: labelColors[style],
  };
}

const EMPTY_DETECTIONS: DetectionResult[] = [];
const EMPTY_EARLY_CANDIDATES: EarlyCandidateEvent[] = [];

export function PanamaMap({
  events,
  stations,
  clusterReferenceStations,
  selectedEvent,
  selectedStation,
  onSelectEvent,
  onSelectStation,
  layers,
  onToggleLayer,
  mapStyle = 'satelite',
  borderTheme = 'blanco',
  onChangeMapStyle,
  onChangeBorderTheme,
  waveState,
  wavePlaying = false,
  waveIsReplay = false,
  autoFollowWaves = true,
  vpKmS = 6.0,
  vsKmS = 3.5,
  detections = EMPTY_DETECTIONS,
  earlyCandidates = EMPTY_EARLY_CANDIDATES,
  clusterMinStations = 3,
  clusterBoxPreviewNonce = 0,
  colors,
  heightClass = 'h-full',
}: PanamaMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const reliefLayerRef = useRef<L.TileLayer | null>(null);
  const graticuleLinesRef = useRef<L.Polyline[]>([]);
  const coastLayerRef = useRef<L.GeoJSON | null>(null);
  const adminGroupRef = useRef<L.LayerGroup | null>(null);
  const borderGroupRef = useRef<L.LayerGroup | null>(null);
  const shakeMapGroupRef = useRef<L.LayerGroup | null>(null);
  const mmiBadgeGroupRef = useRef<L.LayerGroup | null>(null);
  const labelGroupRef = useRef<L.LayerGroup | null>(null);
  const waveGroupRef = useRef<L.LayerGroup | null>(null);
  const stationGroupRef = useRef<L.LayerGroup | null>(null);
  const stationMarkersRef = useRef<
    Map<
      string,
      {
        station: SeismicStation;
        marker: L.Marker;
        blinkWrap: HTMLElement | null;
        svgEl: SVGElement | null;
        polyEl: SVGPolygonElement | null;
        fill: string;
        lockedBlinkFill: string | null;
      }
    >
  >(new Map());
  const clusterBoxGroupRef = useRef<L.LayerGroup | null>(null);
  const epicenterGroupRef = useRef<L.LayerGroup | null>(null);

  const onSelectEventRef = useRef(onSelectEvent);
  const onSelectStationRef = useRef(onSelectStation);
  onSelectEventRef.current = onSelectEvent;
  onSelectStationRef.current = onSelectStation;

  const [layersOpen, setLayersOpen] = useState(false);
  const [legendCollapsed, setLegendCollapsed] = useState(true);
  const [anyStationBlinking, setAnyStationBlinking] = useState(false);
  const [clusterPreviewPhase, setClusterPreviewPhase] = useState<'idle' | 'active' | 'ps_done'>('idle');
  const [clusterPreviewCount, setClusterPreviewCount] = useState(0);
  const [userFreeRoaming, setUserFreeRoaming] = useState(false);
  const [userFreeRoamSecRemaining, setUserFreeRoamSecRemaining] = useState(0);
  const userInteractionTimeRef = useRef<number>(0);
  const lastPreviewNonceRef = useRef<number>(0);

  // Trigger isolated visual preview of the unfilled cluster bounding box without touching real events
  useEffect(() => {
    if (clusterBoxPreviewNonce <= 0 || clusterBoxPreviewNonce === lastPreviewNonceRef.current) return;
    lastPreviewNonceRef.current = clusterBoxPreviewNonce;
    setClusterPreviewPhase('active');
  }, [clusterBoxPreviewNonce]);

  useEffect(() => {
    if (clusterPreviewPhase === 'idle') return;
    if (clusterPreviewPhase === 'active') {
      const t = setTimeout(() => setClusterPreviewPhase('ps_done'), 4500);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setClusterPreviewPhase('idle'), 2000);
    return () => clearTimeout(t);
  }, [clusterPreviewPhase]);

  // Single global clock so ALL detecting active stations blink strictly simultaneously in sync
  useEffect(() => {
    const el = containerRef.current;
    if (!anyStationBlinking) {
      el?.classList.remove('qp-blink-phase-off');
      return;
    }
    el?.classList.remove('qp-blink-phase-off');
    const id = setInterval(() => {
      containerRef.current?.classList.toggle('qp-blink-phase-off');
    }, 360);
    return () => {
      clearInterval(id);
      containerRef.current?.classList.remove('qp-blink-phase-off');
    };
  }, [anyStationBlinking]);

  const activeMmiZones = useMemo(() => {
    if (!layers.shakeMap || !selectedEvent || selectedEvent.magnitude === null) return [];
    return selectedEvent.mmiMap && selectedEvent.mmiMap.length > 0
      ? selectedEvent.mmiMap
      : computePanamaShakeMap(selectedEvent);
  }, [layers.shakeMap, selectedEvent]);

  const mmiByProvince = useMemo(() => {
    const map = new Map<string, (typeof activeMmiZones)[number]>();
    for (const z of activeMmiZones) {
      map.set(z.province, z);
    }
    return map;
  }, [activeMmiZones]);

  const [detectionClockMs, setDetectionClockMs] = useState(() => Date.now());
  const hasAnyRealTimeInputs =
    detections.length > 0 || earlyCandidates.length > 0 || Boolean(selectedEvent);
  const detCount = detections.length;
  const candCount = earlyCandidates.length;
  useEffect(() => {
    if (!hasAnyRealTimeInputs) return;
    setDetectionClockMs(Date.now());
    const id = setInterval(() => setDetectionClockMs(Date.now()), 2000);
    return () => clearInterval(id);
  }, [hasAnyRealTimeInputs, detCount, candCount]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: PANAMA_CENTER,
      zoom: 7.5,
      minZoom: 6,
      maxZoom: 12,
      zoomSnap: 0.05,
      zoomDelta: 0.5,
      zoomControl: false,
      attributionControl: false,
      maxBounds: [
        [3.5, -86.5],
        [12.5, -74.0],
      ],
      maxBoundsViscosity: 0.85,
    });

    map.createPane('coastPane').style.zIndex = '290';
    map.createPane('panamaPane').style.zIndex = '320';
    map.createPane('borderPane').style.zIndex = '360';
    map.createPane('labelPane').style.zIndex = '380';
    map.createPane('mmiBadgePane').style.zIndex = '395';
    map.createPane('wavePane').style.zIndex = '450';
    map.createPane('clusterBoxPane').style.zIndex = '490';
    map.createPane('stationPane').style.zIndex = '520';
    map.createPane('epicenterPane').style.zIndex = '600';

    const graticuleGroup = L.layerGroup().addTo(map);
    const gratLines: L.Polyline[] = [];
    for (let lat = 6; lat <= 11; lat += 1) {
      gratLines.push(
        L.polyline(
          [
            [lat, -85.0],
            [lat, -75.5],
          ],
          { color: '#143254', weight: 1, dashArray: '4 6', interactive: false }
        ).addTo(graticuleGroup)
      );
    }
    for (let lon = -84; lon <= -76; lon += 1) {
      gratLines.push(
        L.polyline(
          [
            [5.5, lon],
            [11.0, lon],
          ],
          { color: '#143254', weight: 1, dashArray: '4 6', interactive: false }
        ).addTo(graticuleGroup)
      );
    }
    graticuleLinesRef.current = gratLines;

    const relief = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 12,
        opacity: 0.56,
      }
    );
    reliefLayerRef.current = relief;

    // Subtle coastal shelf halo around Panama so the Caribbean Sea and Pacific Ocean read clearly
    coastLayerRef.current = L.geoJSON(panamaAdm0 as GeoJSON.FeatureCollection, {
      pane: 'coastPane',
      style: {
        color: '#286094',
        weight: 3.5,
        opacity: 0.45,
        fill: false,
      },
      interactive: false,
    }).addTo(map);

    adminGroupRef.current = L.layerGroup().addTo(map);
    shakeMapGroupRef.current = L.layerGroup().addTo(map);
    borderGroupRef.current = L.layerGroup().addTo(map);
    labelGroupRef.current = L.layerGroup().addTo(map);
    mmiBadgeGroupRef.current = L.layerGroup().addTo(map);
    waveGroupRef.current = L.layerGroup().addTo(map);
    clusterBoxGroupRef.current = L.layerGroup().addTo(map);
    stationGroupRef.current = L.layerGroup().addTo(map);
    epicenterGroupRef.current = L.layerGroup().addTo(map);

    L.control.scale({ position: 'bottomright', imperial: false, maxWidth: 130 }).addTo(map);

    const fitPanamaBounds = (height: number) => {
      const pad = height < 280 ? 10 : 18;
      map.fitBounds(
        [
          [6.9, -83.25],
          [9.82, -76.95],
        ],
        { padding: [pad, pad], animate: false }
      );
    };

    const el = containerRef.current;
    fitPanamaBounds(el?.clientHeight || 500);

    mapRef.current = map;

    const recordUserInteraction = () => {
      userInteractionTimeRef.current = Date.now();
      try {
        map.stop();
      } catch {
        // ignore if map already stopped
      }
    };

    const onUserMapChange = (e: L.LeafletEvent & { originalEvent?: Event }) => {
      if (e.originalEvent) recordUserInteraction();
    };
    map.on('movestart', onUserMapChange);
    map.on('dragstart', recordUserInteraction);
    map.on('drag', recordUserInteraction);
    map.on('zoomstart', onUserMapChange);

    el?.addEventListener('pointerdown', recordUserInteraction, { capture: true, passive: true });
    el?.addEventListener('mousedown', recordUserInteraction, { capture: true, passive: true });
    el?.addEventListener('wheel', recordUserInteraction, { capture: true, passive: true });
    el?.addEventListener('touchstart', recordUserInteraction, { capture: true, passive: true });

    let lastW = el ? el.clientWidth : 0;
    let lastH = el ? el.clientHeight : 0;
    let fittedInitial = lastW > 40 && lastH > 40;
    const ro =
      typeof ResizeObserver !== 'undefined' && el
        ? new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
            const w = el.clientWidth;
            const h = el.clientHeight;
            if (w > 40 && h > 40 && (!fittedInitial || Math.abs(w - lastW) > 50 || Math.abs(h - lastH) > 50)) {
              fittedInitial = true;
              lastW = w;
              lastH = h;
              fitPanamaBounds(h);
            }
          })
        : null;
    if (ro && el) ro.observe(el);

    return () => {
      ro?.disconnect();
      el?.removeEventListener('pointerdown', recordUserInteraction, true);
      el?.removeEventListener('mousedown', recordUserInteraction, true);
      el?.removeEventListener('wheel', recordUserInteraction, true);
      el?.removeEventListener('touchstart', recordUserInteraction, true);
      try {
        map.stop();
        map.off();
        const lMap = map as unknown as {
          _animatingZoom?: boolean;
          _zoomAnimated?: boolean;
          _onZoomTransitionEnd?: () => void;
        };
        lMap._animatingZoom = false;
        lMap._zoomAnimated = false;
        lMap._onZoomTransitionEnd = () => {};
      } catch {
        // ignore if already stopped
      }
      map.remove();
      mapRef.current = null;
    };
  }, []);

  const mapPalette = useMemo(
    () => getMapPalette(mapStyle, borderTheme, layers.relief),
    [mapStyle, borderTheme, layers.relief]
  );

  useEffect(() => {
    const map = mapRef.current;
    const relief = reliefLayerRef.current;
    if (!map || !relief) return;
    relief.setOpacity(mapPalette.satOpacity);
    if (mapPalette.showSat) {
      if (!map.hasLayer(relief)) relief.addTo(map);
    } else if (map.hasLayer(relief)) {
      map.removeLayer(relief);
    }
    for (const line of graticuleLinesRef.current) {
      line.setStyle({ color: mapPalette.gridColor });
    }
    coastLayerRef.current?.setStyle({ color: mapPalette.coastColor });
  }, [mapPalette]);

  // Render Panama Provinces & Comarcas with customizable map style, borders & ShakeMap MMI
  useEffect(() => {
    const group = adminGroupRef.current;
    const borderGroup = borderGroupRef.current;
    const contourGroup = shakeMapGroupRef.current;
    const badgeGroup = mmiBadgeGroupRef.current;
    if (!group || !borderGroup || !contourGroup || !badgeGroup) return;
    group.clearLayers();
    borderGroup.clearLayers();
    contourGroup.clearLayers();
    badgeGroup.clearLayers();

    const hasShake = layers.shakeMap && selectedEvent && selectedEvent.magnitude !== null;
    const geo = panamaAdm1 as GeoJSON.FeatureCollection;

    L.geoJSON(geo, {
      pane: 'panamaPane',
      style: (feature) => {
        const rawName = String(feature?.properties?.shapeName || '');
        const label = normalizeProvinceName(rawName);
        const isComarca = rawName.toLowerCase().includes('comarca');
        const visible = isComarca ? layers.comarcas : layers.provinces;
        const mmiZone = hasShake ? mmiByProvince.get(label) : undefined;

        const baseLandColor = isComarca ? mapPalette.land.comarca : mapPalette.land.province;
        return {
          stroke: false,
          fillColor: mmiZone
            ? mmiZone.color
            : mapPalette.showSat
            ? 'transparent'
            : baseLandColor,
          fillOpacity: mmiZone
            ? mapPalette.showSat
              ? 0.44
              : mapStyle === 'blanco'
              ? 0.62
              : 0.72
            : mapPalette.showSat
            ? 0.06
            : visible
            ? 0.94
            : 0.56,
        };
      },
      interactive: false,
    }).addTo(group);

    L.geoJSON(geo, {
      pane: 'borderPane',
      style: (feature) => {
        const rawName = String(feature?.properties?.shapeName || '');
        const isComarca = rawName.toLowerCase().includes('comarca');
        const visible = isComarca ? layers.comarcas : layers.provinces;
        return {
          color: visible ? mapPalette.border.visible : mapPalette.border.subtle,
          weight: visible ? 1.3 : 0.7,
          opacity: 0.88,
          fill: false,
        };
      },
      onEachFeature: (feature, layer) => {
        const raw = String(feature.properties?.shapeName || '');
        const label = normalizeProvinceName(raw);
        const zone = mmiByProvince.get(label);
        const tip = zone
          ? `${label} · MMI ${zone.roman} (${zone.mmi.toFixed(1)}, ${zone.perceivedLevel}) · PGA ${zone.pgaG.toFixed(3)} g`
          : label;
        layer.bindTooltip(tip, {
          sticky: true,
          className: 'qp-province-tooltip',
          direction: 'top',
        });
      },
    }).addTo(borderGroup);

    if (hasShake) {
      const placed: Array<{ lat: number; lon: number }> = [];
      for (const zone of activeMmiZones) {
        const tooClose = placed.some(
          (p) => Math.hypot(p.lat - zone.centroidLat, p.lon - zone.centroidLon) < 0.24
        );
        if (tooClose) continue;
        placed.push({ lat: zone.centroidLat, lon: zone.centroidLon });

        L.marker([zone.centroidLat + 0.07, zone.centroidLon], {
          pane: 'mmiBadgePane',
          interactive: false,
          icon: L.divIcon({
            className: 'qp-mmi-badge',
            html: `<div style="display:inline-flex;align-items:center;padding:1px 5px;border-radius:4px;background:${zone.color};color:${zone.mmi >= 6.5 ? '#ffffff' : '#0b1322'};border:1.5px solid ${borderTheme === 'blanco' ? '#ffffff' : '#060d18'};box-shadow:0 2px 6px rgba(0,0,0,0.65);font-family:'IBM Plex Mono',monospace;font-size:10px;font-weight:800;line-height:1.15;white-space:nowrap;">${zone.roman}</div>`,
            iconSize: [28, 18],
            iconAnchor: [14, 9],
          }),
        }).addTo(badgeGroup);
      }
    }
  }, [layers.provinces, layers.comarcas, layers.shakeMap, mapStyle, borderTheme, mapPalette, selectedEvent, activeMmiZones, mmiByProvince]);

  // Geographic labels
  useEffect(() => {
    const group = labelGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (!layers.labels) return;

    for (const item of GEOGRAPHIC_LABELS) {
      L.marker([item.lat, item.lon], {
        pane: 'labelPane',
        interactive: false,
        icon: L.divIcon({
          className: 'qp-geo-label',
          html: `<span style="font-size:8.5px;color:${
            item.kind === 'sea' ? mapPalette.label.sea : mapPalette.label.land
          }">${item.name}</span>`,
          iconSize: [140, 14],
          iconAnchor: [70, 7],
        }),
      }).addTo(group);
    }
  }, [layers.labels, mapPalette]);

  const allLookupStations = useMemo(() => {
    if (!clusterReferenceStations || clusterReferenceStations.length === 0) return stations;
    const map = new Map<string, SeismicStation>();
    for (const s of clusterReferenceStations) map.set(s.id, s);
    for (const s of stations) map.set(s.id, s);
    return Array.from(map.values());
  }, [stations, clusterReferenceStations]);

  const visibleStationIds = useMemo(() => new Set(stations.map((s) => s.id)), [stations]);

  // Render Stations: Continuous ordered blinking on active online stations until earthquake passes Panama
  const waveLifecycle = useMemo(() => {
    if (!selectedEvent) return null;
    return computeEventWaveLifecycle({
      epicenterLat: selectedEvent.latitude,
      epicenterLon: selectedEvent.longitude,
      depthKm: selectedEvent.depthKm ?? 10,
      stations: allLookupStations,
      vpKmS,
      vsKmS,
      magnitude: selectedEvent.magnitude,
      elapsedSec: waveState.elapsedSec,
    });
  }, [selectedEvent, allLookupStations, vpKmS, vsKmS, waveState.elapsedSec]);

  const clusterVisualState = useMemo(
    () =>
      resolveClusterVisualState({
        stations: allLookupStations,
        visibleStationIds,
        detections,
        earlyCandidates,
        selectedEvent,
        waveElapsedSec: waveState.elapsedSec,
        waveFinished: Boolean(waveLifecycle?.isFinished),
        wavePlaying,
        vpKmS,
        vsKmS,
        clusterMinStations,
        nowMs: detectionClockMs,
      }),
    [
      allLookupStations,
      visibleStationIds,
      detections,
      earlyCandidates,
      selectedEvent,
      waveState.elapsedSec,
      waveLifecycle?.isFinished,
      wavePlaying,
      vpKmS,
      vsKmS,
      clusterMinStations,
      detectionClockMs,
    ]
  );

  const extraVisibleIdsKey = useMemo(
    () =>
      clusterVisualState.extraVisibleStationIds.size === 0
        ? ''
        : Array.from(clusterVisualState.extraVisibleStationIds).sort().join(','),
    [clusterVisualState.extraVisibleStationIds]
  );

  const displayedStations = useMemo(() => {
    if (!extraVisibleIdsKey) return stations;
    const allowedExtras = new Set(extraVisibleIdsKey.split(','));
    const extras = allLookupStations.filter((s) => allowedExtras.has(s.id));
    return [...stations, ...extras];
  }, [stations, allLookupStations, extraVisibleIdsKey]);

  // Incrementally sync Station markers WITHOUT destroying DOM nodes on 3s SeedLink telemetry refreshes
  useEffect(() => {
    const group = stationGroupRef.current;
    const markerMap = stationMarkersRef.current;
    if (!group) return;
    if (!layers.stations) {
      group.clearLayers();
      markerMap.clear();
      return;
    }

    const incomingIds = new Set(displayedStations.map((s) => s.id));
    for (const [id, entry] of markerMap.entries()) {
      if (!incomingIds.has(id)) {
        group.removeLayer(entry.marker);
        markerMap.delete(id);
      }
    }

    for (const sta of displayedStations) {
      const fill = stationColor(sta.availabilityStatus);
      const isSelected = selectedStation?.id === sta.id;
      const baseSize = isSelected ? 18 : 15;
      const stroke = isSelected ? '#ffffff' : '#0b1424';
      const strokeW = isSelected ? '2' : '1.3';

      const popupHtml = `
        <div style="min-width:220px;font-size:12px;line-height:1.45">
          <div style="font-weight:700;color:#f8fafc;margin-bottom:4px">${sta.network}.${sta.code} — ${sta.name}</div>
          <div style="color:#94a3b8">Institución: <span style="color:#e2e8f0">${sta.institution}</span></div>
          <div style="color:#94a3b8">Ubicación: <span style="color:#e2e8f0">${sta.province} (${formatCoordLat(sta.latitude)}, ${formatCoordLon(sta.longitude)})</span></div>
          <div style="color:#94a3b8">Elevación: <span style="color:#e2e8f0">${sta.elevationM !== null ? `${sta.elevationM} m` : 'Desconocida'}</span></div>
          <div style="color:#94a3b8">Estado: <span style="color:${fill};font-weight:600">${stationStatusLabel(sta.availabilityStatus)}</span></div>
          ${sta.seedlink?.latencySec !== null && sta.seedlink?.latencySec !== undefined ? `<div style="color:#94a3b8">Latencia: <span style="color:#38bdf8;font-weight:600">${sta.seedlink.latencySec.toFixed(1)} s</span></div>` : ''}
          <div style="color:#94a3b8;font-size:11px;margin-top:4px">${sta.statusReason}</div>
        </div>
      `;

      const existing = markerMap.get(sta.id);
      if (existing) {
        existing.station = sta;
        existing.fill = fill;
        const pos = existing.marker.getLatLng();
        if (Math.abs(pos.lat - sta.latitude) > 1e-5 || Math.abs(pos.lng - sta.longitude) > 1e-5) {
          existing.marker.setLatLng([sta.latitude, sta.longitude]);
        }
        if (existing.blinkWrap) {
          existing.blinkWrap.style.width = `${baseSize}px`;
          existing.blinkWrap.style.height = `${baseSize}px`;
        }
        if (existing.svgEl) {
          existing.svgEl.setAttribute('width', String(baseSize));
          existing.svgEl.setAttribute('height', String(baseSize));
        }
        if (existing.polyEl) {
          existing.polyEl.setAttribute('stroke', stroke);
          existing.polyEl.setAttribute('stroke-width', strokeW);
          if (!existing.blinkWrap?.classList.contains('qp-station-detecting')) {
            existing.polyEl.setAttribute('fill', fill);
          }
        }
        if (!existing.marker.getPopup()?.isOpen()) {
          existing.marker.setPopupContent(popupHtml);
        }
        continue;
      }

      const marker = L.marker([sta.latitude, sta.longitude], {
        pane: 'stationPane',
        zIndexOffset: 0,
        icon: L.divIcon({
          className: '',
          html: `<div data-blink-wrap="1" style="width:${baseSize}px;height:${baseSize}px;display:flex;align-items:center;justify-content:center;" aria-label="Estación ${sta.network}.${sta.code}">
            <svg data-sta-svg="1" width="${baseSize}" height="${baseSize}" viewBox="0 0 18 18">
              <polygon data-sta-poly="1" points="9,2 16,15 2,15" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}"/>
            </svg>
          </div>`,
          iconSize: [baseSize, baseSize],
          iconAnchor: [baseSize / 2, baseSize / 2],
        }),
      });

      marker.bindPopup(popupHtml);
      marker.on('click', () => {
        userInteractionTimeRef.current = Date.now();
        const freshStation = markerMap.get(sta.id)?.station || sta;
        onSelectStationRef.current(freshStation);
      });
      marker.addTo(group);
      if (isSelected) {
        marker.openPopup();
      }

      const rootEl = marker.getElement();
      markerMap.set(sta.id, {
        station: sta,
        marker,
        blinkWrap: rootEl ? (rootEl.querySelector('[data-blink-wrap="1"]') as HTMLElement | null) : null,
        svgEl: rootEl ? (rootEl.querySelector('[data-sta-svg="1"]') as SVGElement | null) : null,
        polyEl: rootEl ? (rootEl.querySelector('[data-sta-poly="1"]') as SVGPolygonElement | null) : null,
        fill,
        lockedBlinkFill: null,
      });
    }
  }, [displayedStations, layers.stations, selectedStation?.id]);

  // Center & open popup when a station is explicitly selected
  const prevSelectedStationIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedStation) {
      prevSelectedStationIdRef.current = null;
      return;
    }
    if (!mapRef.current) return;
    if (prevSelectedStationIdRef.current === selectedStation.id) return;
    prevSelectedStationIdRef.current = selectedStation.id;

    userInteractionTimeRef.current = Date.now();
    const map = mapRef.current;
    if (!(map as unknown as { _mapPane?: HTMLElement })._mapPane) return;
    const targetZoom = Math.max(9, map.getZoom());
    map.setView([selectedStation.latitude, selectedStation.longitude], targetZoom, {
      animate: true,
      duration: 0.6,
    });

    const entry = stationMarkersRef.current.get(selectedStation.id);
    if (entry?.marker) {
      entry.marker.openPopup();
    }
  }, [selectedStation]);

  // Toggle synchronized blinking classes & Tetris cluster squares in-place on existing DOM markers
  useEffect(() => {
    if (!layers.stations) {
      setAnyStationBlinking(false);
      clusterBoxGroupRef.current?.clearLayers();
      return;
    }
    const markerMap = stationMarkersRef.current;
    if (markerMap.size === 0) {
      setAnyStationBlinking(false);
      clusterBoxGroupRef.current?.clearLayers();
      return;
    }

    const needed = Math.max(1, Math.min(6, Math.round(clusterMinStations || 3)));
    const hasRealActivatedCluster = clusterVisualState.activatedStations.length >= needed;
    const isIsolatedPreview = clusterPreviewPhase !== 'idle' && !hasRealActivatedCluster;

    let previewStationsList: SeismicStation[] = [];
    if (isIsolatedPreview) {
      const pool = displayedStations.filter((s) =>
        isOperationalStationStatus(s.availabilityStatus)
      );
      previewStationsList = pool.slice(0, needed);
    }
    const previewStationIds = new Set(previewStationsList.map((s) => s.id));

    let blinkingFound = false;

    for (const [id, entry] of markerMap.entries()) {
      const sta = entry.station;
      // Lazily resolve DOM handles if Leaflet attached element asynchronously
      if (!entry.blinkWrap || !entry.svgEl || !entry.polyEl) {
        const rootEl = entry.marker.getElement();
        if (rootEl) {
          entry.blinkWrap = rootEl.querySelector('[data-blink-wrap="1"]') as HTMLElement | null;
          entry.svgEl = rootEl.querySelector('[data-sta-svg="1"]') as SVGElement | null;
          entry.polyEl = rootEl.querySelector('[data-sta-poly="1"]') as SVGPolygonElement | null;
        }
      }

      const isOperational = isOperationalStationStatus(sta.availabilityStatus);
      const isRealBlinking = isOperational && clusterVisualState.blinkingStationIds.has(id);
      const isPreviewBlinking =
        isOperational && isIsolatedPreview && clusterPreviewPhase === 'active' && previewStationIds.has(id);
      const isBlinking = isRealBlinking || isPreviewBlinking;

      const phase = isRealBlinking
        ? clusterVisualState.stationPhaseById.get(id) || 'DET'
        : isPreviewBlinking
        ? 'SIM'
        : '';
      const noteEntry = clusterVisualState.stationNoteById.get(id);
      const etaNote = noteEntry?.etaNote || '';
      const snrRejectedNote = noteEntry?.snrRejectedNote || '';
      const hasDirectClusterDet = phase === 'DET';

      if (isBlinking) {
        blinkingFound = true;
      }

      const wrap = entry.blinkWrap;
      const wasBlinking = Boolean(wrap?.classList.contains('qp-station-detecting'));
      if (isBlinking && !wasBlinking) {
        entry.lockedBlinkFill = entry.fill;
      } else if (!isBlinking) {
        entry.lockedBlinkFill = null;
      }
      const displayFill = isBlinking ? entry.lockedBlinkFill || entry.fill : entry.fill;

      if (wrap) {
        if (isBlinking) {
          wrap.classList.add('qp-station-detecting');
          wrap.dataset.telemetry = sta.availabilityStatus;
        } else {
          wrap.classList.remove('qp-station-detecting');
          delete wrap.dataset.telemetry;
        }
      }

      if (entry.polyEl) {
        entry.polyEl.setAttribute('fill', displayFill);
      }

      if (entry.svgEl) {
        entry.svgEl.style.opacity =
          isBlinking && waveLifecycle?.isFading && !hasDirectClusterDet
            ? String(Math.max(0.25, waveLifecycle.waveOpacity))
            : '';
      }

      entry.marker.setZIndexOffset(isBlinking ? 300 : 0);

      if (entry.marker.getPopup()?.isOpen()) {
        entry.marker.setPopupContent(`
          <div style="min-width:220px;font-size:12px;line-height:1.45">
            <div style="font-weight:700;color:#f8fafc;margin-bottom:4px">${sta.network}.${sta.code} — ${sta.name}</div>
            <div style="color:#94a3b8">Institución: <span style="color:#e2e8f0">${sta.institution}</span></div>
            <div style="color:#94a3b8">Ubicación: <span style="color:#e2e8f0">${sta.province} (${formatCoordLat(sta.latitude)}, ${formatCoordLon(sta.longitude)})</span></div>
            <div style="color:#94a3b8">Elevación: <span style="color:#e2e8f0">${sta.elevationM !== null ? `${sta.elevationM} m` : 'Desconocida'}</span></div>
            <div style="color:#94a3b8">Estado: <span style="color:${displayFill};font-weight:600">${stationStatusLabel(sta.availabilityStatus)}</span></div>
            ${sta.seedlink?.latencySec !== null && sta.seedlink?.latencySec !== undefined ? `<div style="color:#94a3b8">Latencia: <span style="color:#38bdf8;font-weight:600">${sta.seedlink.latencySec.toFixed(1)} s</span></div>` : ''}
            ${hasDirectClusterDet ? `<div style="color:${displayFill};font-weight:600;margin-top:4px">✓ Estación detectando señal sísmica real</div>` : ''}
            ${etaNote ? `<div style="color:#38bdf8;font-weight:600;margin-top:4px">≈ ${etaNote}</div>` : ''}
            ${snrRejectedNote ? `<div style="color:#94a3b8;font-size:11px;margin-top:4px">○ ${snrRejectedNote}</div>` : ''}
            <div style="color:#94a3b8;font-size:11px;margin-top:4px">${sta.statusReason}</div>
          </div>
        `);
      }
    }

    // Draw thin unfilled cluster Tetris squares around activated stations until cluster completes P+S
    const boxGroup = clusterBoxGroupRef.current;
    if (boxGroup) {
      boxGroup.clearLayers();
      let boxStations: Array<{ latitude: number; longitude: number }> =
        clusterVisualState.activatedStations;
      let pDone = clusterVisualState.pDetected;
      let sDone = clusterVisualState.sDetected;

      if (isIsolatedPreview) {
        boxStations = previewStationsList.map((s) => ({
          latitude: s.latitude,
          longitude: s.longitude,
        }));
        pDone = clusterPreviewPhase === 'ps_done';
        sDone = clusterPreviewPhase === 'ps_done';
        const previewLen = boxStations.length;
        setClusterPreviewCount((prev) => (prev === previewLen ? prev : previewLen));
      } else if (clusterPreviewPhase === 'idle') {
        setClusterPreviewCount((prev) => (prev === 0 ? prev : 0));
      }

      const cells = computeClusterSquareCells({
        activatedStations: boxStations,
        clusterMinStations,
        pDetected: pDone,
        sDetected: sDone,
      });
      for (const cell of cells) {
        L.rectangle(
          [
            [cell.minLat, cell.minLon],
            [cell.maxLat, cell.maxLon],
          ],
          {
            pane: 'clusterBoxPane',
            color: colors.clusterBox || '#22ff66',
            weight: 2.5,
            opacity: 0.96,
            fill: false,
            interactive: false,
            className: 'qp-cluster-box',
          }
        ).addTo(boxGroup);
      }
    }

    setAnyStationBlinking((prev) => (prev === blinkingFound ? prev : blinkingFound));
  }, [displayedStations, layers.stations, selectedStation?.id, waveLifecycle, clusterVisualState, clusterMinStations, colors.clusterBox, clusterPreviewPhase]);

  // Render Epicenters
  useEffect(() => {
    const group = epicenterGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (!layers.epicenters) return;

    const visibleEvents = events.slice(0, 40);
    if (selectedEvent && !visibleEvents.some((e) => e.internalId === selectedEvent.internalId)) {
      visibleEvents.unshift(selectedEvent);
    }
    const latestEventId = visibleEvents[0]?.internalId;

    for (const ev of visibleEvents) {
      const isSelected = selectedEvent?.internalId === ev.internalId;
      const isLatest = ev.internalId === latestEventId;
      const size = isSelected ? 30 : isLatest ? 20 : 12;
      const strokeColor = colors.epicenter || '#ef4444';
      const opacity = isSelected ? 1 : isLatest ? 0.92 : 0.7;
      const magLabel = formatMagnitude(ev.magnitude, ev.magnitudeType, { includeScale: true });

      const marker = L.marker([ev.latitude, ev.longitude], {
        pane: 'epicenterPane',
        zIndexOffset: isSelected ? 500 : isLatest ? 250 : 0,
        icon: L.divIcon({
          className: '',
          html: `<svg width="${size}" height="${size}" viewBox="0 0 24 24" style="opacity:${opacity};filter:${
            isSelected ? 'drop-shadow(0 2px 5px rgba(0,0,0,0.8))' : 'none'
          }" aria-label="Epicentro ${ev.region}">
            <line x1="4.5" y1="4.5" x2="19.5" y2="19.5" stroke="#060d18" stroke-width="5.4" stroke-linecap="round"/>
            <line x1="19.5" y1="4.5" x2="4.5" y2="19.5" stroke="#060d18" stroke-width="5.4" stroke-linecap="round"/>
            <line x1="4.5" y1="4.5" x2="19.5" y2="19.5" stroke="${strokeColor}" stroke-width="${
              isSelected ? 3.2 : 2.8
            }" stroke-linecap="round"/>
            <line x1="19.5" y1="4.5" x2="4.5" y2="19.5" stroke="${strokeColor}" stroke-width="${
              isSelected ? 3.2 : 2.8
            }" stroke-linecap="round"/>
          </svg>`,
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2],
        }),
      });

      marker.bindPopup(`
        <div style="min-width:220px;font-size:12px;line-height:1.45">
          <div style="font-weight:700;color:${ev.isSimulated ? '#fbbf24' : '#f87171'};margin-bottom:4px">
            ${ev.isSimulated ? '[SIMULACIÓN] ' : ev.isHistorical ? '[HISTÓRICO] ' : ''}${magLabel}
          </div>
          <div style="color:#f8fafc;font-weight:600">${ev.region}</div>
          <div style="color:#94a3b8">Provincia/Zona: <span style="color:#e2e8f0">${ev.province}</span></div>
          <div style="color:#94a3b8">Hora Nacional: <span style="color:#e2e8f0">${formatPanamaDateTime(ev.originTimeUtc)}</span></div>
          <div style="color:#94a3b8">Profundidad: <span style="color:#e2e8f0">${ev.depthKm !== null ? `${ev.depthKm.toFixed(1)} km` : 'Desconocida'}</span></div>
          <div style="color:#94a3b8">Fuente: <span style="color:#e2e8f0">${ev.source}</span></div>
        </div>
      `);

      marker.on('click', () => onSelectEventRef.current(ev));
      marker.addTo(group);
    }

    // Render chronological historical epicenter positions as numbered gray circles while preserving current epicenter symbol
    if (selectedEvent) {
      const priorRelocations = getRenderablePreviousRelocations(selectedEvent);
      for (let i = 0; i < priorRelocations.length; i++) {
        const pt = priorRelocations[i];
        const stepNum = pt.relocationNumber ?? i + 1;
        const prelimSize = 18;
        const magStr = formatMagnitude(pt.magnitude, pt.magnitudeType || selectedEvent.magnitudeType);
        const depthStr = pt.depthKm !== null ? `${pt.depthKm.toFixed(1)} km` : 'Desconocida';

        const prelimMarker = L.marker([pt.latitude, pt.longitude], {
          pane: 'epicenterPane',
          zIndexOffset: 380 + i,
          icon: L.divIcon({
            className: '',
            html: `<div style="width:${prelimSize}px;height:${prelimSize}px;border-radius:9999px;background:#64748b;border:1.5px solid #cbd5e1;color:#ffffff;font-family:'IBM Plex Mono',monospace;font-size:10px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 4px rgba(0,0,0,0.75);line-height:1;" data-testid="relocation-circle-${stepNum}" aria-label="Relocalización previa ${stepNum}">${stepNum}</div>`,
            iconSize: [prelimSize, prelimSize],
            iconAnchor: [prelimSize / 2, prelimSize / 2],
          }),
        });

        prelimMarker.bindTooltip(
          `Relocalización previa N°${stepNum} · ${magStr} · Prof ${depthStr} · ${formatPanamaDateTime(pt.timestampUtc)}`,
          { direction: 'top', className: 'qp-province-tooltip' }
        );
        prelimMarker.bindPopup(`
          <div style="min-width:225px;font-size:11.5px;line-height:1.45">
            <div style="font-weight:700;color:#cbd5e1;margin-bottom:4px">
              Posición Epicentral Anterior N°${stepNum}
            </div>
            <div style="color:#94a3b8">Coordenadas: <span style="color:#e2e8f0;font-family:monospace">${formatCoordLat(pt.latitude)} · ${formatCoordLon(pt.longitude)}</span></div>
            <div style="color:#94a3b8">Fecha/Hora: <span style="color:#e2e8f0">${formatPanamaDateTime(pt.timestampUtc)} (${formatUtcTime(pt.timestampUtc)} UTC)</span></div>
            <div style="color:#94a3b8">Magnitud / Prof.: <span style="color:#e2e8f0">${magStr} · ${depthStr}</span></div>
            <div style="color:#94a3b8">ID Solución: <span style="color:#e2e8f0;font-family:monospace">${pt.solutionId}</span></div>
            <div style="color:#94a3b8">Validación: <span style="color:#34d399">${pt.validationState}</span></div>
            ${pt.nextSolutionId ? `<div style="color:#94a3b8">Solución posterior: <span style="color:#cbd5e1;font-family:monospace">${pt.nextSolutionId}</span></div>` : ''}
          </div>
        `, { autoPanPaddingTopLeft: L.point(230, 20) });
        prelimMarker.addTo(group);
      }
    }
  }, [events, layers.epicenters, selectedEvent, colors.epicenter]);

  // Render P and S Waves around selected event epicenter (with smooth fadeout at end of event)
  useEffect(() => {
    const group = waveGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (!selectedEvent || !waveLifecycle || waveLifecycle.isFinished || waveLifecycle.waveOpacity <= 0) {
      return;
    }

    const op = waveLifecycle.waveOpacity;

    if (layers.pWave && waveState.pFrontActive && waveState.pRadiusKm > 0.2) {
      L.circle([selectedEvent.latitude, selectedEvent.longitude], {
        pane: 'wavePane',
        radius: waveState.pRadiusKm * 1000,
        color: colors.pWave,
        weight: 2.5,
        opacity: op,
        fill: false,
        interactive: false,
      }).addTo(group);

      // JQuake-style P-Wavefront Badge
      if (waveState.pRadiusKm >= 8) {
        const dLat = (waveState.pRadiusKm * 0.707) / 111;
        const cosLat = Math.cos((selectedEvent.latitude * Math.PI) / 180);
        const dLon = (waveState.pRadiusKm * 0.707) / (111 * (cosLat || 1));
        L.marker([selectedEvent.latitude + dLat, selectedEvent.longitude + dLon], {
          pane: 'wavePane',
          interactive: false,
          icon: L.divIcon({
            className: 'qp-wave-edge-badge',
            html: `<div style="display:inline-flex;align-items:center;gap:3px;padding:1px 5px;border-radius:4px;background:#0284c7;color:#ffffff;font-family:'IBM Plex Mono',monospace;font-size:9px;font-weight:700;box-shadow:0 1px 4px rgba(0,0,0,0.8);white-space:nowrap;opacity:${op};"><span>P</span><span style="font-size:8px;opacity:0.85">${waveState.pRadiusKm.toFixed(0)}km</span></div>`,
            iconSize: [52, 16],
            iconAnchor: [26, 8],
          }),
        }).addTo(group);
      }
    }

    if (layers.sWave && waveState.sFrontActive && waveState.sRadiusKm > 0.2) {
      L.circle([selectedEvent.latitude, selectedEvent.longitude], {
        pane: 'wavePane',
        radius: waveState.sRadiusKm * 1000,
        color: colors.sWave,
        weight: 2.2,
        opacity: op,
        fill: true,
        fillColor: colors.sWave,
        fillOpacity: 0.22 * op,
        interactive: false,
      }).addTo(group);

      // JQuake-style S-Wavefront Badge
      if (waveState.sRadiusKm >= 8) {
        const dLat = -(waveState.sRadiusKm * 0.707) / 111;
        const cosLat = Math.cos((selectedEvent.latitude * Math.PI) / 180);
        const dLon = (waveState.sRadiusKm * 0.707) / (111 * (cosLat || 1));
        L.marker([selectedEvent.latitude + dLat, selectedEvent.longitude + dLon], {
          pane: 'wavePane',
          interactive: false,
          icon: L.divIcon({
            className: 'qp-wave-edge-badge',
            html: `<div style="display:inline-flex;align-items:center;gap:3px;padding:1px 5px;border-radius:4px;background:#dc2626;color:#ffffff;font-family:'IBM Plex Mono',monospace;font-size:9px;font-weight:700;box-shadow:0 1px 4px rgba(0,0,0,0.8);white-space:nowrap;opacity:${op};"><span>S</span><span style="font-size:8px;opacity:0.85">${waveState.sRadiusKm.toFixed(0)}km</span></div>`,
            iconSize: [52, 16],
            iconAnchor: [26, 8],
          }),
        }).addTo(group);
      }
    }

    // Panama City marker label removed per user request (retaining all arrival times in interface list)
  }, [selectedEvent, layers.pWave, layers.sWave, waveState, waveLifecycle, colors.pWave, colors.sWave]);

  const wasWaveFollowRef = useRef(false);
  const followEventIdRef = useRef<string | null>(null);
  const followMinZoomRef = useRef<number>(9.75);
  const lastCameraSetViewAtRef = useRef<number>(0);

  const waveFollowActive = Boolean(
    autoFollowWaves &&
      selectedEvent &&
      wavePlaying &&
      (!waveLifecycle || !waveLifecycle.isFinished)
  );

  // Monitor user interaction during an active event: allow zooming and panning freely for 3s before re-centering
  useEffect(() => {
    if (!waveFollowActive) {
      setUserFreeRoaming((prev) => (prev ? false : prev));
      setUserFreeRoamSecRemaining((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const id = setInterval(() => {
      const elapsedSinceInteraction = Date.now() - userInteractionTimeRef.current;
      if (elapsedSinceInteraction < 3000) {
        const rem = Math.ceil((3000 - elapsedSinceInteraction) / 1000);
        setUserFreeRoaming((prev) => (prev ? prev : true));
        setUserFreeRoamSecRemaining((prev) => (prev === rem ? prev : rem));
      } else {
        setUserFreeRoaming((prev) => (prev ? false : prev));
        setUserFreeRoamSecRemaining((prev) => (prev === 0 ? prev : 0));
      }
    }, 120);
    return () => clearInterval(id);
  }, [waveFollowActive]);

  // Dynamic camera: zoom in centered on epicenter when an event plays, progressively zoom out
  // proportionally as waves expand keeping epicenter centered, then re-center full Panama on finish.
  useEffect(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el || !(map as unknown as { _mapPane?: HTMLElement })._mapPane) return;

    const currentEvId = selectedEvent?.internalId || null;
    if (followEventIdRef.current !== currentEvId || (waveState.elapsedSec <= 0.15 && wavePlaying)) {
      followEventIdRef.current = currentEvId;
      followMinZoomRef.current = 9.75;
    }

    if (waveFollowActive && selectedEvent) {
      const waveRadius = Math.max(waveState.pRadiusKm, waveState.sRadiusKm);
      const computedZoom = computeEpicenterCameraZoom({
        waveRadiusKm: waveRadius,
        viewportWidthPx: el.clientWidth,
        viewportHeightPx: el.clientHeight,
        epicenterLat: selectedEvent.latitude,
        minZoom: 6.25,
        maxZoom: 9.75,
      });
      const targetZoom = Math.min(followMinZoomRef.current, computedZoom);
      followMinZoomRef.current = targetZoom;

      const justStarted = !wasWaveFollowRef.current;
      wasWaveFollowRef.current = true;

      // Allow user to pan and zoom freely during the 3 seconds following any user interaction
      const elapsedSinceInteraction = Date.now() - userInteractionTimeRef.current;
      if (elapsedSinceInteraction < 3000) {
        return;
      }

      if (justStarted) {
        lastCameraSetViewAtRef.current = Date.now();
        map.setView([selectedEvent.latitude, selectedEvent.longitude], targetZoom, {
          animate: true,
          duration: 0.45,
        });
      } else if (!(map as unknown as { _animatingZoom?: boolean })._animatingZoom) {
        const now = Date.now();
        const curCenter = map.getCenter();
        const curZoom = map.getZoom();
        const centerDrifted =
          Math.abs(curCenter.lat - selectedEvent.latitude) > 0.01 ||
          Math.abs(curCenter.lng - selectedEvent.longitude) > 0.01;
        const zoomDrifted = Math.abs(curZoom - targetZoom) >= 0.04;
        if ((centerDrifted || zoomDrifted) && now - lastCameraSetViewAtRef.current >= 240) {
          lastCameraSetViewAtRef.current = now;
          map.setView([selectedEvent.latitude, selectedEvent.longitude], targetZoom, {
            animate: true,
            duration: 0.35,
          });
        }
      }
      return;
    }

    // Recenter back to all of Panama when wave propagation finishes (or resets to t=0 after following)
    if (
      wasWaveFollowRef.current &&
      (waveLifecycle?.isFinished || (!wavePlaying && waveState.elapsedSec === 0) || !selectedEvent)
    ) {
      wasWaveFollowRef.current = false;
      followMinZoomRef.current = 9.75;
      lastCameraSetViewAtRef.current = Date.now();
      const h = el.clientHeight || 500;
      const pad = h < 280 ? 10 : 18;
      map.fitBounds(
        [
          [6.9, -83.25],
          [9.82, -76.95],
        ],
        { padding: [pad, pad], animate: true, duration: 0.65 }
      );
    }
  }, [
    waveFollowActive,
    wavePlaying,
    waveLifecycle?.isFinished,
    selectedEvent,
    waveState.pRadiusKm,
    waveState.sRadiusKm,
    waveState.elapsedSec,
    userFreeRoaming,
  ]);

  const handleCenterPanama = () => {
    const h = containerRef.current?.clientHeight || 500;
    const pad = h < 280 ? 10 : 18;
    mapRef.current?.fitBounds(
      [
        [6.9, -83.25],
        [9.82, -76.95],
      ],
      { padding: [pad, pad] }
    );
  };

  const handleCenterEvent = () => {
    if (!selectedEvent || !mapRef.current) return;
    mapRef.current.setView([selectedEvent.latitude, selectedEvent.longitude], 9, {
      animate: true,
    });
  };

  return (
    <div
      className={`relative flex w-full flex-col overflow-hidden rounded-lg border border-[#1e324e] bg-[#060d18] ${heightClass}`}
    >
      <div className="relative min-h-0 w-full flex-1">
        <div
          ref={containerRef}
          data-testid="panama-map-canvas"
          data-map-style={mapStyle}
          data-camera-mode={waveFollowActive ? 'epicenter-follow' : 'panama-overview'}
          className="absolute inset-0"
          aria-label="Mapa sísmico exclusivo de la República de Panamá"
        />
      </div>

      {/* JQuake / GlobalQuake Style EEW Monitor HUD (strictly distinguishes real live vs replay/simulation) */}
      {selectedEvent && wavePlaying && waveLifecycle && !waveLifecycle.isFinished && (() => {
        const isActuallyLive =
          !waveIsReplay &&
          evaluateLiveWaveEligibility({
            event: selectedEvent,
            stations,
            vpKmS,
            vsKmS,
          }).eligible;
        const cleanSource = (selectedEvent.source || 'QuakePa')
          .replace(/\bEn Vivo\b/gi, isActuallyLive ? 'En Vivo' : 'Registro')
          .trim();
        const bannerTitle = selectedEvent.isSimulated
          ? `Simulación Controlada · ${cleanSource}`
          : isActuallyLive
          ? `Alerta Sísmica en Vivo · ${cleanSource}`
          : `Reproducción Diferida (modelo cinemático) · ${cleanSource}`;
        return (
        <div
          data-testid="jquake-eew-hud"
          className={`pointer-events-auto absolute top-2 left-1/2 z-[740] -translate-x-1/2 flex max-w-[calc(100vw-36px)] flex-col rounded-lg border bg-[#060e1c]/95 px-3 py-1.5 shadow-2xl backdrop-blur-md animate-in fade-in zoom-in-95 ${
            isActuallyLive ? 'border-red-500/45' : selectedEvent.isSimulated ? 'border-amber-500/45' : 'border-sky-500/40'
          }`}
        >
          <div className={`flex items-center justify-between gap-3 border-b pb-1 text-[10px] ${
            isActuallyLive ? 'border-red-500/20' : selectedEvent.isSimulated ? 'border-amber-500/20' : 'border-sky-500/20'
          }`}>
            <div className={`flex items-center gap-1.5 font-bold uppercase tracking-wider ${
              isActuallyLive ? 'text-red-400' : selectedEvent.isSimulated ? 'text-amber-300' : 'text-sky-300'
            }`}>
              <span className="relative flex h-2 w-2">
                {isActuallyLive && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75"></span>
                )}
                <span className={`relative inline-flex h-2 w-2 rounded-full ${
                  isActuallyLive ? 'bg-red-500' : selectedEvent.isSimulated ? 'bg-amber-400' : 'bg-sky-400'
                }`}></span>
              </span>
              <span>{bannerTitle}</span>
            </div>
            <div className="font-mono text-[10px] text-slate-300">
              t + {waveState.elapsedSec.toFixed(1)}s
            </div>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            {/* Big Magnitude Display */}
            <div
              className="flex items-center justify-center rounded px-2 py-0.5 font-mono text-base font-black text-white shadow-md sm:text-lg"
              style={{
                backgroundColor:
                  (selectedEvent.magnitude ?? 0) >= 6.0
                    ? '#dc2626'
                    : (selectedEvent.magnitude ?? 0) >= 5.0
                    ? '#ea580c'
                    : (selectedEvent.magnitude ?? 0) >= 4.0
                    ? '#d97706'
                    : '#0284c7',
              }}
            >
              {formatMagnitude(selectedEvent.magnitude, selectedEvent.magnitudeType)}
            </div>

            {/* Epicenter & Depth */}
            <div className="text-left leading-tight">
              <div className="max-w-[140px] truncate text-xs font-bold text-slate-100 sm:max-w-[200px]">
                {selectedEvent.province}
              </div>
              <div className="font-mono text-[10px] text-slate-400">
                Prof: {selectedEvent.depthKm !== null ? `${selectedEvent.depthKm.toFixed(0)} km` : '10 km'}
              </div>
            </div>

            {/* Panama City ETA */}
            <div className="border-l border-[#243b5c] pl-2.5 text-left leading-tight">
              <div className="text-[10px] font-semibold text-slate-300">Cd. de Panamá:</div>
              <div className="flex items-center gap-1.5 font-mono text-xs font-bold">
                <span className="text-sky-300">
                  P: {waveState.elapsedSec >= waveLifecycle.panamaCityPArrivalSec ? '✓' : `${Math.max(0, waveLifecycle.panamaCityPArrivalSec - waveState.elapsedSec).toFixed(0)}s`}
                </span>
                <span
                  className={
                    waveState.elapsedSec >= waveLifecycle.panamaCitySArrivalSec
                      ? 'font-black text-red-400'
                      : 'text-amber-300'
                  }
                >
                  S: {waveState.elapsedSec >= waveLifecycle.panamaCitySArrivalSec ? 'Llegó' : `${Math.max(0, waveLifecycle.panamaCitySArrivalSec - waveState.elapsedSec).toFixed(0)}s`}
                </span>
              </div>
            </div>

            {/* Max MMI Intensity badge */}
            {selectedEvent.magnitude !== null && (
              <div className="hidden border-l border-[#243b5c] pl-2.5 sm:block">
                <div className="text-[10px] text-slate-400">Intensidad máx:</div>
                <div className="font-mono text-xs font-bold text-red-400">
                  {selectedEvent.mmiMap?.[0]?.roman || 'VI'} ({selectedEvent.mmiMap?.[0]?.perceivedLevel || 'Fuerte'})
                </div>
              </div>
            )}
          </div>
        </div>
        );
      })()}

      {/* Floating Free-Roaming Cooldown Pill: allows user to freely pan & zoom during an event, then recenters after 3s */}
      {userFreeRoaming && waveFollowActive && (
        <div className="pointer-events-auto absolute top-20 left-1/2 z-[750] -translate-x-1/2 flex items-center gap-2 rounded-full border border-sky-400/50 bg-[#081528]/95 px-3 py-1 text-xs text-sky-200 shadow-xl backdrop-blur-md">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75"></span>
            <span className="relative inline-flex h-2 w-2 rounded-full bg-sky-500"></span>
          </span>
          <span>
            Cámara libre · Re-centrando en <strong>{userFreeRoamSecRemaining}s</strong>
          </span>
          <button
            type="button"
            onClick={() => {
              userInteractionTimeRef.current = 0;
              lastCameraSetViewAtRef.current = Date.now();
              setUserFreeRoaming(false);
              if (selectedEvent && mapRef.current) {
                mapRef.current.setView(
                  [selectedEvent.latitude, selectedEvent.longitude],
                  followMinZoomRef.current,
                  { animate: true, duration: 0.35 }
                );
              }
            }}
            className="ml-1 rounded bg-sky-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/40"
          >
            Re-centrar
          </button>
        </div>
      )}

      {/* Floating Cluster Box Visual Preview Status Pill (strictly isolated, never touches real data) */}
      {clusterPreviewPhase !== 'idle' && (
        <div
          data-testid="cluster-preview-banner"
          className="pointer-events-auto absolute top-2 left-1/2 z-[760] -translate-x-1/2 flex items-center gap-2 rounded-md border bg-[#060e1c]/95 px-3 py-1.5 text-[11px] shadow-xl backdrop-blur-md"
          style={{ borderColor: colors.clusterBox || '#22ff66' }}
        >
          <span
            className="inline-block h-3 w-3 shrink-0 rounded-[1px] border-2"
            style={{ borderColor: colors.clusterBox || '#22ff66' }}
          />
          <span className="text-slate-100">
            {clusterPreviewPhase === 'active'
              ? `Vista previa · Cuadros clúster (${clusterPreviewCount || clusterMinStations} est.) — tipo Tetris sin relleno, activos hasta P+S`
              : 'Vista previa · Onda P y S detectadas → cuadros eliminados'}
          </span>
          <button
            type="button"
            onClick={() => setClusterPreviewPhase('idle')}
            className="rounded border border-slate-600 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* Top-left Legend (height-bounded so it never touches the bottom-left horizontal toolbar) */}
      <div
        data-testid="map-legend-panel"
        className="pointer-events-auto absolute top-2 left-2 z-[710] flex max-h-[calc(100%-52px)] max-w-[215px] flex-col rounded-md border border-[#243b5c] bg-[#0a1526]/92 px-2.5 py-1.5 text-[11px] text-slate-200 backdrop-blur-sm"
      >
        <div className="flex shrink-0 items-center justify-between gap-2.5">
          <span className="font-semibold text-slate-100">Simbología</span>
          <button
            type="button"
            onClick={() => {
              setLegendCollapsed((v) => {
                const opening = v === true;
                if (opening) setLayersOpen(false);
                return !v;
              });
            }}
            className="text-[10px] text-sky-400 hover:text-sky-300"
          >
            {legendCollapsed ? 'Mostrar' : 'Ocultar'}
          </button>
        </div>
        {!legendCollapsed && (
          <div className="mt-1.5 space-y-1 overflow-y-auto pr-0.5 text-[10px]">
            <div className="flex items-center gap-2">
              <span className="inline-block h-2.5 w-2.5 rotate-45 border border-transparent text-center font-bold leading-none text-red-500">
                ✕
              </span>
              <span>Epicentro actual / final</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-flex h-3 w-3 items-center justify-center rounded-full border border-slate-300 bg-slate-500 font-mono text-[8px] font-bold text-white">
                1
              </span>
              <span>Relocalización previa (1, 2, 3...)</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-blue-500" />
              <span>Onda P (primaria, sin relleno)</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-red-500 bg-red-500/30" />
              <span>Onda S (secundaria, área roja)</span>
            </div>
            <div className="my-1 border-t border-[#1e324e]" />
            <div className="flex items-center gap-2">
              <span className="text-green-500">▲</span>
              <span>Estación activa en línea</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-yellow-400">▲</span>
              <span>Estación retrasada</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-red-500">▲</span>
              <span>Estación offline / histórica</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="qp-legend-blink text-green-500">▲</span>
              <span>Parpadea: estación detectando</span>
            </div>
            <div className="flex items-center gap-2">
              <span
                data-testid="legend-cluster-box-swatch"
                className="relative inline-flex h-3 w-4 shrink-0 items-center"
                aria-hidden="true"
              >
                <span
                  className="inline-block h-2 w-2 rounded-[1px] border-[1.5px]"
                  style={{ borderColor: colors.clusterBox || '#22ff66' }}
                />
                <span
                  className="-ml-[1.5px] -mt-[4px] inline-block h-2 w-2 rounded-[1px] border-[1.5px]"
                  style={{ borderColor: colors.clusterBox || '#22ff66' }}
                />
              </span>
              <span>Cuadros clúster (tipo Tetris, hasta P+S)</span>
            </div>
            {layers.shakeMap && selectedEvent?.magnitude !== null && (
              <>
                <div className="my-1 border-t border-[#1e324e]" />
                <div className="font-semibold text-slate-300">Intensidad MMI (ShakeMap)</div>
                <div className="grid grid-cols-5 gap-1 pt-0.5 text-center font-mono text-[9px] font-bold">
                  <span className="rounded px-1 py-0.5 text-slate-900" style={{ background: '#acd8e9' }}>II</span>
                  <span className="rounded px-1 py-0.5 text-slate-900" style={{ background: '#7bc87f' }}>IV</span>
                  <span className="rounded px-1 py-0.5 text-slate-900" style={{ background: '#f7e600' }}>V</span>
                  <span className="rounded px-1 py-0.5 text-slate-900" style={{ background: '#ffaa00' }}>VI</span>
                  <span className="rounded px-1 py-0.5 text-white" style={{ background: '#ff0000' }}>VII+</span>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Top-right Layers & Style Customizer (height-bounded and auto-clears Simbología on narrow screens) */}
      <div
        data-testid="map-layers-panel"
        className="pointer-events-auto absolute top-2 right-2 z-[720] flex max-h-[calc(100%-48px)] flex-col items-end"
      >
        <button
          type="button"
          onClick={() => {
            setLayersOpen((v) => {
              const opening = v === false;
              if (opening) setLegendCollapsed(true);
              return !v;
            });
          }}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#243b5c] bg-[#0a1526]/92 px-2.5 py-1.5 text-xs font-medium text-slate-200 backdrop-blur-sm hover:border-sky-500/50 hover:text-white"
        >
          <Layers className="h-3.5 w-3.5 text-sky-400" />
          <span>Capas</span>
        </button>

        {layersOpen && (
          <div className="mt-1.5 min-h-0 w-64 max-w-[calc(100vw-20px)] overflow-y-auto rounded-md border border-[#243b5c] bg-[#0a1526]/96 p-2.5 text-xs shadow-xl backdrop-blur-sm">
            {onChangeMapStyle && (
              <div className="mb-2 border-b border-[#1e324e] pb-2">
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Estilo del mapa
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {MAP_STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeMapStyle(opt.id)}
                      className={`rounded border px-1 py-1 text-[10px] font-semibold transition-colors ${
                        mapStyle === opt.id
                          ? 'border-sky-400 bg-sky-600/35 text-white'
                          : 'border-[#243b5c] bg-[#081220] text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {onChangeBorderTheme && (
              <div className="mb-2 border-b border-[#1e324e] pb-2">
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Límites territoriales
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {BORDER_THEME_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeBorderTheme(opt.id)}
                      className={`flex items-center justify-center gap-1.5 rounded border px-1.5 py-1 text-[10px] font-semibold transition-colors ${
                        borderTheme === opt.id
                          ? 'border-sky-400 bg-sky-600/35 text-white'
                          : 'border-[#243b5c] bg-[#081220] text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-sm border border-slate-500"
                        style={{ backgroundColor: opt.swatch }}
                      />
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Capas activas
            </div>
            {(
              [
                ['provinces', 'Provincias de Panamá'],
                ['comarcas', 'Comarcas Indígenas'],
                ['shakeMap', 'Intensidad MMI (ShakeMap)'],
                ['relief', 'Relieve satelital (solo Panamá)'],
                ['stations', 'Estaciones sismológicas'],
                ['epicenters', 'Epicentros'],
                ['pWave', 'Frente de Onda P'],
                ['sWave', 'Frente de Onda S'],
                ['labels', 'Etiquetas geográficas'],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-[#132540]"
              >
                <span className="text-slate-200">{label}</span>
                <input
                  type="checkbox"
                  checked={layers[key]}
                  onChange={() => onToggleLayer(key)}
                  className="accent-sky-500"
                />
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Bottom-left Horizontal Map Controls (compact 32px height, zero collision with top-left Simbología) */}
      <div
        data-testid="map-zoom-toolbar"
        className="pointer-events-auto absolute bottom-2 left-2 z-[700] flex items-center"
      >
        <div className="flex flex-row overflow-hidden rounded-md border border-[#243b5c] bg-[#0a1526]/92 shadow-md backdrop-blur-sm">
          <button
            type="button"
            onClick={() => {
              userInteractionTimeRef.current = Date.now();
              mapRef.current?.zoomIn();
            }}
            title="Acercar"
            aria-label="Acercar mapa"
            className="border-r border-[#1e324e] p-1.5 text-slate-200 hover:bg-[#152844] hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              userInteractionTimeRef.current = Date.now();
              mapRef.current?.zoomOut();
            }}
            title="Alejar"
            aria-label="Alejar mapa"
            className="border-r border-[#1e324e] p-1.5 text-slate-200 hover:bg-[#152844] hover:text-white"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleCenterPanama}
            title="Centrar en Panamá"
            aria-label="Centrar mapa en Panamá"
            className="border-r border-[#1e324e] p-1.5 text-sky-400 hover:bg-[#152844] hover:text-sky-300"
          >
            <LocateFixed className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleCenterEvent}
            disabled={!selectedEvent}
            title="Centrar en evento seleccionado"
            aria-label="Centrar en evento seleccionado"
            className="p-1.5 text-slate-200 hover:bg-[#152844] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Crosshair className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Scientific wave & ShakeMap disclaimer overlay (only on wide screens with safe side clearance) */}
      <div className="pointer-events-none absolute bottom-2 left-1/2 z-[690] hidden max-w-[calc(100%-340px)] -translate-x-1/2 truncate rounded border border-[#1e324e] bg-[#081220]/82 px-2.5 py-0.5 text-[10px] text-slate-400 xl:block">
        Panamá · ShakeMap MMI: GMPE/GMICE regional · Ondas P/S: cinemática isotrópica
      </div>
    </div>
  );
}
