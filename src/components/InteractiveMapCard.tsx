import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  Map as GoogleMapCanvas,
  InfoWindow,
  Pin,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  Bike,
  Car,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Footprints,
  Loader2,
  MapPin,
  Maximize2,
  Navigation,
  Phone,
  Route,
  Star,
} from 'lucide-react';
import { computeRouteApi, fetchMapsClientConfigApi } from '../services/aiService';
import type { MapDataPayload, MapPlaceItem, MapStopPoint, MapTravelMode } from '../types/chat';

export const GMP_SOLUTION_ATTRIBUTION_IDS = ['gmp_mcp_codeassist_v1_aistudio'];

interface InteractiveMapCardProps {
  mapData: MapDataPayload;
  onMapDataUpdated?: (updated: MapDataPayload) => void;
}

function decodeEncodedPolyline(encoded: string): Array<{ lat: number; lng: number }> {
  const poly: Array<{ lat: number; lng: number }> = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let b: number;
    let shift = 0;
    let result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlng = result & 1 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    poly.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return poly;
}

interface RouteOverlayAndBoundsProps {
  encodedPolyline?: string;
  isReferencePolyline?: boolean;
  pointsToFit: Array<{ lat: number; lng: number }>;
  fitTrigger: number;
  defaultCenter: { lat: number; lng: number };
  defaultZoom: number;
}

const RouteOverlayAndBounds: React.FC<RouteOverlayAndBoundsProps> = ({
  encodedPolyline,
  isReferencePolyline = false,
  pointsToFit,
  fitTrigger,
  defaultCenter,
  defaultZoom,
}) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const coreLib = useMapsLibrary('core');

  // Render encoded route polyline cleanly via Maps Library
  useEffect(() => {
    if (!map || !mapsLib || !encodedPolyline) return;
    const path = decodeEncodedPolyline(encodedPolyline);
    if (path.length === 0) return;

    const polyline = new mapsLib.Polyline({
      path,
      geodesic: true,
      strokeColor: isReferencePolyline ? '#d97706' : '#2563eb',
      strokeOpacity: isReferencePolyline ? 0.8 : 0.9,
      strokeWeight: 5,
      map,
    });

    return () => {
      polyline.setMap(null);
    };
  }, [map, mapsLib, encodedPolyline, isReferencePolyline]);

  // Auto-fit bounds when map loads, route updates, or user clicks Zoom to Fit
  useEffect(() => {
    if (!map || !coreLib) return;
    if (pointsToFit.length === 0) {
      map.setCenter(defaultCenter);
      map.setZoom(defaultZoom);
      return;
    }
    if (pointsToFit.length === 1) {
      map.setCenter(pointsToFit[0]);
      map.setZoom(Math.max(14, defaultZoom));
      return;
    }

    const bounds = new coreLib.LatLngBounds();
    for (const pt of pointsToFit) {
      bounds.extend(pt);
    }
    if (encodedPolyline) {
      const path = decodeEncodedPolyline(encodedPolyline);
      // Sample polyline vertices into bounds so curved routes stay inside viewport
      const step = Math.max(1, Math.floor(path.length / 24));
      for (let i = 0; i < path.length; i += step) {
        bounds.extend(path[i]);
      }
    }
    map.fitBounds(bounds, { top: 44, right: 44, bottom: 44, left: 44 });
  }, [map, coreLib, pointsToFit, encodedPolyline, fitTrigger, defaultCenter, defaultZoom]);

  return null;
};

const TRAVEL_MODES: Array<{
  mode: MapTravelMode;
  label: string;
  displayTag: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { mode: 'DRIVE', label: 'Drive', displayTag: 'DRIVE', Icon: Car },
  { mode: 'WALK', label: 'Walk', displayTag: 'WALK', Icon: Footprints },
  { mode: 'BICYCLE', label: 'Cycle', displayTag: 'CYCLE', Icon: Bike },
];

function getDisplayModeTag(mode?: MapTravelMode): string {
  if (mode === 'BICYCLE') return 'CYCLE';
  if (mode === 'WALK') return 'WALK';
  return 'DRIVE';
}

export const InteractiveMapCard: React.FC<InteractiveMapCardProps> = ({
  mapData,
  onMapDataUpdated,
}) => {
  const [mapsJsApiKey, setMapsJsApiKey] = useState<string>('');
  const [configLoaded, setConfigLoaded] = useState(false);
  const [selectedRouteIndex, setSelectedRouteIndex] = useState(mapData.selectedRouteIndex ?? 0);
  const [selectedPlace, setSelectedPlace] = useState<MapPlaceItem | null>(null);
  const [selectedStop, setSelectedStop] = useState<MapStopPoint | null>(null);
  const [showSteps, setShowSteps] = useState(false);
  const [pendingMode, setPendingMode] = useState<MapTravelMode | null>(null);
  const [modeSwitchError, setModeSwitchError] = useState<string | null>(null);
  const [fitTrigger, setFitTrigger] = useState(0);

  const switchSeqRef = useRef(0);
  const switchAbortRef = useRef<AbortController | null>(null);
  const isSwitchingMode = pendingMode !== null;

  useEffect(() => {
    setSelectedRouteIndex(mapData.selectedRouteIndex ?? 0);
    setSelectedPlace(null);
    setSelectedStop(null);
  }, [mapData]);

  useEffect(() => {
    return () => {
      switchAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    let active = true;
    void fetchMapsClientConfigApi().then((cfg) => {
      if (!active) return;
      setMapsJsApiKey(cfg.mapsJsApiKey || '');
      setConfigLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const routes = mapData.routes || [];
  const activeRoute = routes[selectedRouteIndex] || routes[0];
  const places = mapData.places || [];
  const stops = mapData.stops || [];

  const pointsToFit = useMemo(() => {
    const pts: Array<{ lat: number; lng: number }> = [];
    if (mapData.userLocation) {
      pts.push({ lat: mapData.userLocation.lat, lng: mapData.userLocation.lng });
    }
    for (const st of stops) {
      pts.push({ lat: st.lat, lng: st.lng });
    }
    for (const pl of places) {
      pts.push({ lat: pl.lat, lng: pl.lng });
    }
    return pts;
  }, [mapData.userLocation, stops, places]);

  const handleSwitchTravelMode = useCallback(
    async (nextMode: MapTravelMode) => {
      if (mapData.kind !== 'route') return;
      if (pendingMode === nextMode) return;
      if (!pendingMode && nextMode === mapData.travelMode && !modeSwitchError) return;

      const originStop = stops[0];
      const destStop = stops[stops.length - 1];
      if (!originStop || !destStop) return;

      switchAbortRef.current?.abort();
      const controller = new AbortController();
      switchAbortRef.current = controller;
      const reqSeq = ++switchSeqRef.current;

      const waypointStops = stops.length > 2 ? stops.slice(1, -1) : undefined;
      setPendingMode(nextMode);
      setModeSwitchError(null);
      try {
        const updated = await computeRouteApi({
          origin: originStop,
          destination: destStop,
          waypoints: waypointStops,
          travelMode: nextMode,
          alternatives: true,
          optimizeWaypoints: mapData.queryMeta?.optimizeWaypoints,
          userLocation: mapData.userLocation,
          signal: controller.signal,
        });
        if (reqSeq !== switchSeqRef.current) return;
        setSelectedRouteIndex(0);
        setShowSteps(false);
        setFitTrigger((n) => n + 1);
        onMapDataUpdated?.(updated);
      } catch (err) {
        if (reqSeq !== switchSeqRef.current) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setModeSwitchError(
          err instanceof Error
            ? err.message
            : `Could not calculate ${getDisplayModeTag(nextMode).toLowerCase()} route.`
        );
      } finally {
        if (reqSeq === switchSeqRef.current) {
          setPendingMode(null);
        }
      }
    },
    [mapData, stops, pendingMode, modeSwitchError, onMapDataUpdated]
  );

  const totalSteps = useMemo(() => {
    if (!activeRoute) return [];
    return activeRoute.legs.flatMap((leg) => leg.steps);
  }, [activeRoute]);

  const isEstimatedRoute = Boolean(activeRoute?.isEstimatedDuration ?? mapData.isEstimatedDuration);
  const routeNotice = activeRoute?.notice || mapData.notice;
  const isReferenceOnlyRoute = activeRoute?.isBicycleSafeRoute === false;
  const activeModeTag = getDisplayModeTag(activeRoute?.travelMode || mapData.travelMode);

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      {/* Header Bar */}
      <div className="flex flex-wrap items-start justify-between gap-2.5 border-b border-zinc-200/80 bg-zinc-50/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
            {mapData.kind === 'route' ? (
              <Route className="h-4 w-4" />
            ) : mapData.kind === 'location' ? (
              <Navigation className="h-4 w-4" />
            ) : (
              <MapPin className="h-4 w-4" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h4 className="break-words text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {mapData.title}
            </h4>
            {mapData.kind === 'route' && activeRoute ? (
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className="inline-flex items-center rounded-md bg-blue-600/10 px-1.5 py-0.5 text-[11px] font-semibold tracking-wide text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                  {activeModeTag}
                </span>
                <span className="font-medium text-zinc-700 dark:text-zinc-200">
                  {activeRoute.distanceText}
                </span>
                <span className="text-zinc-400" aria-hidden="true">
                  •
                </span>
                <span
                  className={`inline-flex items-center gap-1 font-semibold ${
                    isEstimatedRoute
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-zinc-900 dark:text-zinc-100'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5 shrink-0" />
                  <span>{activeRoute.durationText}</span>
                </span>
              </div>
            ) : mapData.subtitle ? (
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{mapData.subtitle}</p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {mapsJsApiKey && (
            <button
              type="button"
              onClick={() => setFitTrigger((n) => n + 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
              title="Zoom to fit all markers and route"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              <span>Fit</span>
            </button>
          )}
          <a
            href={mapData.openInGoogleMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-700"
          >
            <span>Open in Maps</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {/* Route Travel Mode Switcher & Alternative Route Tabs */}
      {mapData.kind === 'route' && (
        <div className="border-b border-zinc-200/80 px-4 py-2.5 dark:border-zinc-800">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="grid w-full grid-cols-3 gap-1 rounded-xl border border-zinc-200 bg-zinc-100/70 p-0.5 sm:max-w-[360px] dark:border-zinc-700 dark:bg-zinc-800/80">
              {TRAVEL_MODES.map(({ mode, label, Icon }) => {
                const isActive = (pendingMode || mapData.travelMode || 'DRIVE') === mode;
                const isModeLoading = pendingMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => void handleSwitchTravelMode(mode)}
                    className={`inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      isActive
                        ? 'bg-white text-blue-600 shadow-xs dark:bg-zinc-900 dark:text-blue-400'
                        : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                    }`}
                  >
                    {isModeLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Icon className="h-3.5 w-3.5" />
                    )}
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {pendingMode && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Calculating {getDisplayModeTag(pendingMode).toLowerCase()} route...</span>
              </span>
            )}
          </div>

          {routes.length > 1 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {routes.map((rt, idx) => {
                const active = idx === selectedRouteIndex;
                return (
                  <button
                    key={rt.routeIndex}
                    type="button"
                    onClick={() => {
                      setSelectedRouteIndex(idx);
                      setFitTrigger((n) => n + 1);
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-left text-xs transition ${
                      active
                        ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/60 dark:bg-blue-950/40 dark:text-blue-300'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
                    }`}
                  >
                    <span className="font-semibold">{rt.label}:</span> {rt.durationText} ({rt.distanceText})
                  </button>
                );
              })}
            </div>
          )}

          {isEstimatedRoute && routeNotice && (
            <div className="mt-2 flex items-start gap-2 rounded-xl border border-amber-300/70 bg-amber-50/90 px-3 py-2 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-100">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{routeNotice}</span>
            </div>
          )}

          {modeSwitchError && (
            <p className="mt-1.5 text-xs text-amber-600 dark:text-amber-400">{modeSwitchError}</p>
          )}
        </div>
      )}

      {/* Interactive Google Map Canvas */}
      {configLoaded && mapsJsApiKey ? (
        <div className="relative h-72 w-full sm:h-80">
          <APIProvider apiKey={mapsJsApiKey}>
            <GoogleMapCanvas
              mapId="DEMO_MAP_ID"
              internalUsageAttributionIds={GMP_SOLUTION_ATTRIBUTION_IDS}
              defaultCenter={mapData.center}
              defaultZoom={mapData.zoom || 13}
              gestureHandling="greedy"
              disableDefaultUI={false}
              className="h-full w-full"
            >
              <RouteOverlayAndBounds
                encodedPolyline={activeRoute?.encodedPolyline}
                isReferencePolyline={isReferenceOnlyRoute}
                pointsToFit={pointsToFit}
                fitTrigger={fitTrigger}
                defaultCenter={mapData.center}
                defaultZoom={mapData.zoom || 13}
              />

              {/* User Location Marker */}
              {mapData.userLocation && (
                <AdvancedMarker
                  position={{
                    lat: mapData.userLocation.lat,
                    lng: mapData.userLocation.lng,
                  }}
                  title="Your Current Location"
                >
                  <Pin background="#2563eb" borderColor="#1d4ed8" glyphColor="#ffffff" />
                </AdvancedMarker>
              )}

              {/* Route Stops (Origin / Waypoints / Destination) */}
              {stops.map((st, idx) => (
                <AdvancedMarker
                  key={`stop_${idx}_${st.lat}_${st.lng}`}
                  position={{ lat: st.lat, lng: st.lng }}
                  onClick={() => {
                    setSelectedPlace(null);
                    setSelectedStop(st);
                  }}
                >
                  <Pin
                    background={
                      st.role === 'origin'
                        ? '#16a34a'
                        : st.role === 'destination'
                        ? '#dc2626'
                        : st.role === 'user'
                        ? '#2563eb'
                        : '#d97706'
                    }
                    borderColor="#ffffff"
                    glyphColor="#ffffff"
                    glyph={
                      st.role === 'origin'
                        ? 'A'
                        : st.role === 'destination'
                        ? 'B'
                        : st.role === 'waypoint'
                        ? String(idx)
                        : undefined
                    }
                  />
                </AdvancedMarker>
              ))}

              {/* Place Search Result Markers */}
              {places.map((pl, idx) => (
                <AdvancedMarker
                  key={pl.placeId}
                  position={{ lat: pl.lat, lng: pl.lng }}
                  onClick={() => {
                    setSelectedStop(null);
                    setSelectedPlace(pl);
                  }}
                >
                  <Pin
                    background={selectedPlace?.placeId === pl.placeId ? '#1d4ed8' : '#e11d48'}
                    borderColor="#ffffff"
                    glyphColor="#ffffff"
                    glyph={String(idx + 1)}
                  />
                </AdvancedMarker>
              ))}

              {selectedPlace && (
                <InfoWindow
                  position={{ lat: selectedPlace.lat, lng: selectedPlace.lng }}
                  onCloseClick={() => setSelectedPlace(null)}
                >
                  <div className="max-w-xs p-1 text-zinc-900">
                    <p className="text-sm font-semibold">{selectedPlace.name}</p>
                    <p className="mt-0.5 text-xs text-zinc-600">{selectedPlace.address}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                      {typeof selectedPlace.rating === 'number' && (
                        <span className="font-medium text-amber-600">
                          ★ {selectedPlace.rating.toFixed(1)}
                          {selectedPlace.userRatingCount ? ` (${selectedPlace.userRatingCount})` : ''}
                        </span>
                      )}
                      {typeof selectedPlace.openNow === 'boolean' && (
                        <span className={selectedPlace.openNow ? 'text-emerald-600' : 'text-rose-600'}>
                          {selectedPlace.openNow ? 'Open now' : 'Closed'}
                        </span>
                      )}
                    </div>
                  </div>
                </InfoWindow>
              )}

              {selectedStop && (
                <InfoWindow
                  position={{ lat: selectedStop.lat, lng: selectedStop.lng }}
                  onCloseClick={() => setSelectedStop(null)}
                >
                  <div className="max-w-xs p-1 text-zinc-900">
                    <p className="text-sm font-semibold">{selectedStop.label}</p>
                    {selectedStop.address && (
                      <p className="mt-0.5 text-xs text-zinc-600">{selectedStop.address}</p>
                    )}
                  </div>
                </InfoWindow>
              )}
            </GoogleMapCanvas>
          </APIProvider>
        </div>
      ) : (
        <div className="border-b border-zinc-200/80 bg-zinc-50 px-4 py-3 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-400">
          Interactive map preview unavailable without browser Maps key; use the details and{' '}
          <a
            href={mapData.openInGoogleMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-blue-600 underline dark:text-blue-400"
          >
            Open in Google Maps
          </a>
          .
        </div>
      )}

      {/* Multi-Stop Waypoint Summary */}
      {mapData.kind === 'route' && stops.length > 0 && (
        <div className="border-t border-zinc-200/80 px-4 py-2.5 text-xs dark:border-zinc-800">
          <div className="flex flex-wrap items-center gap-1.5 text-zinc-700 dark:text-zinc-300">
            {stops.map((st, idx) => (
              <React.Fragment key={`stp_${idx}`}>
                <button
                  type="button"
                  onClick={() => setSelectedStop(st)}
                  className="rounded-md bg-zinc-100 px-2 py-0.5 font-medium hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700"
                >
                  {idx === 0 ? 'Start: ' : idx === stops.length - 1 ? 'Dest: ' : `Stop ${idx}: `}
                  {st.label}
                </button>
                {idx < stops.length - 1 && <span className="text-zinc-400">→</span>}
              </React.Fragment>
            ))}
          </div>
          {activeRoute?.warnings && activeRoute.warnings.length > 0 && !isEstimatedRoute && (
            <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400">
              Note: {activeRoute.warnings.join(' ')}
            </p>
          )}
        </div>
      )}

      {/* Expandable Turn-by-Turn Navigation Steps */}
      {mapData.kind === 'route' && totalSteps.length > 0 && (
        <div className="border-t border-zinc-200/80 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setShowSteps((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800/50"
          >
            <span>
              {isReferenceOnlyRoute
                ? `Reference road directions (${totalSteps.length} steps — verify bicycle access)`
                : `Turn-by-turn directions (${totalSteps.length} steps)`}
            </span>
            {showSteps ? (
              <ChevronUp className="h-4 w-4 text-zinc-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-zinc-400" />
            )}
          </button>

          {showSteps && (
            <ol className="max-h-64 divide-y divide-zinc-100 overflow-y-auto border-t border-zinc-200/70 px-4 text-xs dark:divide-zinc-800 dark:border-zinc-800">
              {totalSteps.map((step, idx) => (
                <li key={idx} className="flex items-start justify-between gap-3 py-2">
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-zinc-100 text-[11px] font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {idx + 1}
                    </span>
                    <span className="text-zinc-800 dark:text-zinc-200">{step.instruction}</span>
                  </div>
                  <span className="shrink-0 whitespace-nowrap text-zinc-500 dark:text-zinc-400">
                    {step.distanceText} • {step.durationText}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      {/* Places List */}
      {places.length > 0 && (
        <div className="divide-y divide-zinc-100 border-t border-zinc-200/80 dark:divide-zinc-800 dark:border-zinc-800">
          {places.slice(0, 6).map((place, idx) => {
            const isSelected = selectedPlace?.placeId === place.placeId;
            return (
              <div
                key={place.placeId}
                onClick={() => setSelectedPlace(place)}
                className={`cursor-pointer px-4 py-2.5 transition ${
                  isSelected
                    ? 'bg-blue-50/70 dark:bg-blue-950/30'
                    : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-rose-600/10 text-[11px] font-semibold text-rose-600 dark:bg-rose-500/15 dark:text-rose-400">
                        {idx + 1}
                      </span>
                      <span className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {place.name}
                      </span>
                      {place.primaryType && (
                        <span className="hidden truncate text-xs text-zinc-500 sm:inline dark:text-zinc-400">
                          • {place.primaryType}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate pl-7 text-xs text-zinc-600 dark:text-zinc-400">
                      {place.address}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-3 pl-7 text-xs text-zinc-500 dark:text-zinc-400">
                      {typeof place.rating === 'number' && (
                        <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                          <Star className="h-3 w-3 fill-current" />
                          {place.rating.toFixed(1)}
                          {place.userRatingCount ? ` (${place.userRatingCount})` : ''}
                        </span>
                      )}
                      {typeof place.openNow === 'boolean' && (
                        <span
                          className={`inline-flex items-center gap-1 ${
                            place.openNow
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          <Clock className="h-3 w-3" />
                          {place.openNow ? 'Open now' : 'Closed'}
                        </span>
                      )}
                      {place.distanceText && <span>{place.distanceText} away</span>}
                      {place.phoneNumber && (
                        <span className="inline-flex items-center gap-1">
                          <Phone className="h-3 w-3" />
                          {place.phoneNumber}
                        </span>
                      )}
                    </div>
                  </div>
                  {place.googleMapsUri && (
                    <a
                      href={place.googleMapsUri}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="shrink-0 rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
                      title="View place on Google Maps"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
