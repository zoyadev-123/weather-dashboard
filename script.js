"use strict";

/* ==========================================================================
   Windsock: weather dashboard

   How the file is organised (each section could become its own React file):
     1. Config            settings and weather-code table
     2. State             one object that describes what is on screen
     3. Storage           safe LocalStorage helpers
     4. API               fetch, errors, and turning raw JSON into our own shape
     5. Formatting        temperatures, times, wind
     6. DOM helpers       small functions that build elements safely
     7. Render            draw the state on the page
     8. Actions           load weather, favourites, units, theme
     9. Search box        suggestions and keyboard control
    10. Start             connect events and load the last city

   Data flows one way:  user event -> action -> state changes -> render
   ========================================================================== */

/* 1. CONFIG ---------------------------------------------------------------- */
// Docs: https://open-meteo.com/en/docs  and  https://open-meteo.com/en/docs/geocoding-api
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

const REQUEST_TIMEOUT = 12000; // give up after 12 seconds
const TYPING_DELAY = 300;      // wait for a pause in typing before searching
const MAX_RECENTS = 6;
const MAX_FAVOURITES = 12;
const DAY_SECONDS = 86400;
const MISSING = "–";           // shown when the API has no value

const STARTER_CITIES = ["Multan, Pakistan", "Lahore, Pakistan", "Karachi, Pakistan", "London, United Kingdom", "Tokyo, Japan"];

// WMO weather codes -> [description, icon, sky colour].
// Icons and skies ending in "*" have a day version and a night version.
const WEATHER_CODES = {
  0: ["Clear sky", "clear*", "clear*"],
  1: ["Mostly clear", "clear*", "clear*"],
  2: ["Partly cloudy", "partly*", "clear*"],
  3: ["Overcast", "cloud", "cloudy*"],
  45: ["Fog", "fog", "fog"],
  48: ["Freezing fog", "fog", "fog"],
  51: ["Light drizzle", "drizzle", "rain"],
  53: ["Drizzle", "drizzle", "rain"],
  55: ["Heavy drizzle", "drizzle", "rain"],
  56: ["Light freezing drizzle", "drizzle", "rain"],
  57: ["Freezing drizzle", "drizzle", "rain"],
  61: ["Light rain", "rain", "rain"],
  63: ["Rain", "rain", "rain"],
  65: ["Heavy rain", "rain", "rain"],
  66: ["Light freezing rain", "rain", "rain"],
  67: ["Freezing rain", "rain", "rain"],
  71: ["Light snow", "snow", "snow"],
  73: ["Snow", "snow", "snow"],
  75: ["Heavy snow", "snow", "snow"],
  77: ["Snow grains", "snow", "snow"],
  80: ["Light showers", "rain", "rain"],
  81: ["Showers", "rain", "rain"],
  82: ["Heavy showers", "rain", "rain"],
  85: ["Light snow showers", "snow", "snow"],
  86: ["Heavy snow showers", "snow", "snow"],
  95: ["Thunderstorm", "storm", "storm"],
  96: ["Thunderstorm, light hail", "storm", "storm"],
  99: ["Thunderstorm, heavy hail", "storm", "storm"],
};

/* 2. STATE ------------------------------------------------------------------ */
// In React each of these would become a useState value.
const state = {
  city: null,       // the city whose weather is on screen
  weather: null,    // its weather, always stored in Celsius and km/h
  loading: false,
  error: null,      // { title, text, retry }
  unit: "c",
  windUnit: "kmh",
  theme: document.documentElement.dataset.theme,
  favourites: [],
  recents: [],
};

/* 3. STORAGE ------------------------------------------------------------------ */
// LocalStorage only holds text, so JSON converts to and from it.
// It can throw (private browsing, full, blocked), so every call is guarded.
function readStorage(key, fallback) {
  try {
    const text = localStorage.getItem(`windsock.${key}`);
    return text === null ? fallback : JSON.parse(text);
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(`windsock.${key}`, JSON.stringify(value));
  } catch {
    // The app still works; it just won't remember this next time.
  }
}

// Saved data may be old or edited by hand, so keep only usable cities.
function readCities(key, limit) {
  const saved = readStorage(key, []);
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((city) => city && typeof city.name === "string" && Number.isFinite(city.latitude) && Number.isFinite(city.longitude))
    .slice(0, limit);
}

/* 4. API ------------------------------------------------------------------------ */
// Our own error type. `kind` lets the interface choose a helpful message.
class ApiError extends Error {
  constructor(kind, detail = "") {
    super(detail || kind);
    this.name = "ApiError";
    this.kind = kind; // offline | network | timeout | busy | server | request | bad-data | not-found
  }
}

/**
 * Fetch a URL and return its JSON.
 * `signal` lets the caller cancel. A cancelled request throws an "AbortError".
 */
async function fetchJson(url, signal) {
  const controller = new AbortController();
  let timedOut = false;
  const cancel = () => controller.abort();
  const timer = setTimeout(() => { timedOut = true; cancel(); }, REQUEST_TIMEOUT);
  signal.addEventListener("abort", cancel);
  if (signal.aborted) cancel();

  try {
    const response = await fetch(url, { signal: controller.signal });

    // fetch() does NOT throw for 400 or 500 answers, so check them ourselves.
    if (!response.ok) {
      const body = await response.json().catch(() => ({})); // an outage page may not be JSON
      if (response.status === 429) throw new ApiError("busy");
      if (response.status >= 500) throw new ApiError("server");
      throw new ApiError("request", body.reason); // Open-Meteo sends { error: true, reason: "..." }
    }

    return await response.json();
  } catch (error) {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    if (timedOut) throw new ApiError("timeout");
    if (error instanceof ApiError) throw error;
    if (error instanceof SyntaxError) throw new ApiError("bad-data"); // the reply wasn't valid JSON
    throw new ApiError(navigator.onLine ? "network" : "offline");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

/** Find cities by name. Returns [] when nothing matches. */
async function searchCities(name, signal, count = 8) {
  const params = new URLSearchParams({ name, count, language: "en", format: "json" });
  const data = await fetchJson(`${GEOCODING_URL}?${params}`, signal);
  // When there are no matches the API leaves "results" out completely.
  const results = Array.isArray(data?.results) ? data.results : [];
  return results.map((item) => ({
    id: item.id,
    name: item.name,
    region: item.admin1 || "",
    country: item.country || item.country_code || "",
    latitude: item.latitude,
    longitude: item.longitude,
  }));
}

/** Get the weather for one city. */
async function getWeather(city, signal) {
  const params = new URLSearchParams({
    latitude: city.latitude,
    longitude: city.longitude,
    current: "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,wind_direction_10m,visibility",
    hourly: "temperature_2m,weather_code,precipitation_probability,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,uv_index_max",
    timezone: "auto",       // days start at the city's midnight, not ours
    timeformat: "unixtime", // exact moments; we format them in the city's timezone
    forecast_days: 7,
    forecast_hours: 24,     // starts at the current hour
  });
  return parseWeather(await fetchJson(`${FORECAST_URL}?${params}`, signal));
}

/**
 * Turn Open-Meteo's JSON into the shape this app uses.
 * The API sends parallel arrays: { time: [t0, t1], temperature_2m: [20, 21] }.
 * We want a list of objects:    [{ time: t0, temp: 20 }, { time: t1, temp: 21 }].
 */
function parseWeather(data) {
  const { current, hourly, daily } = data ?? {};
  if (!current || !Number.isFinite(current.temperature_2m)) throw new ApiError("bad-data");

  const weather = {
    timeZone: safeTimeZone(data.timezone),
    fetchedAt: Date.now() / 1000,
    now: {
      temp: current.temperature_2m,
      feelsLike: current.apparent_temperature,
      humidity: current.relative_humidity_2m,
      windSpeed: current.wind_speed_10m,
      windDirection: current.wind_direction_10m,
      visibility: current.visibility, // metres
      code: current.weather_code,
      isDay: current.is_day !== 0,
    },
    // ?. and ?? mean a missing list becomes an empty one instead of a crash.
    hours: (hourly?.time ?? []).map((time, i) => ({
      time,
      temp: hourly.temperature_2m?.[i],
      code: hourly.weather_code?.[i],
      rain: hourly.precipitation_probability?.[i],
      isDay: hourly.is_day?.[i] !== 0,
    })).filter((hour) => Number.isFinite(hour.temp)),
    days: (daily?.time ?? []).map((time, i) => ({
      time,
      code: daily.weather_code?.[i],
      high: daily.temperature_2m_max?.[i],
      low: daily.temperature_2m_min?.[i],
      rain: daily.precipitation_probability_max?.[i],
      uv: daily.uv_index_max?.[i],
      sunrise: daily.sunrise?.[i],
      sunset: daily.sunset?.[i],
    })).filter((day) => Number.isFinite(day.high) && Number.isFinite(day.low)),
  };

  // The first hour is labelled "Now", so it should agree with the current reading.
  const { temp, code, isDay } = weather.now;
  if (weather.hours.length) Object.assign(weather.hours[0], { temp, code, isDay });
  return weather;
}

/* 5. FORMATTING ------------------------------------------------------------------- */
function safeTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat("en", { timeZone }); // throws if the browser doesn't know it
    return timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Format a Unix time (seconds) as it reads on a clock in the city. */
function formatTime(seconds, options, locale = "en-US") {
  if (!Number.isFinite(seconds)) return MISSING;
  const timeZone = state.weather.timeZone;
  return new Intl.DateTimeFormat(locale, { timeZone, ...options }).format(new Date(seconds * 1000));
}

const clockTime = (seconds) => formatTime(seconds, { hour: "numeric", minute: "2-digit" });
const dateKey = (seconds) => formatTime(seconds, { year: "numeric", month: "2-digit", day: "2-digit" });

const toUnit = (celsius) => (state.unit === "f" ? celsius * 9 / 5 + 32 : celsius);

function formatTemp(celsius) {
  if (!Number.isFinite(celsius)) return MISSING;
  const rounded = Math.round(toUnit(celsius)) + 0; // "+ 0" turns -0 into 0
  return `${String(rounded).replace("-", "\u2212")}°`;
}

const formatNumber = (value, unit) => (Number.isFinite(value) ? `${Math.round(value)}${unit}` : MISSING);

function formatVisibility(metres) {
  if (!Number.isFinite(metres)) return MISSING;
  if (metres < 1000) return `${Math.round(metres)} m`;
  const km = metres / 1000;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

function formatUv(value) {
  if (!Number.isFinite(value)) return MISSING;
  const index = Math.round(value);
  const level = index <= 2 ? "low" : index <= 5 ? "moderate" : index <= 7 ? "high" : index <= 10 ? "very high" : "extreme";
  return `${index}, ${level}`;
}

/** 0 = north, 90 = east... The API gives the direction the wind comes FROM. */
function compass(degrees) {
  return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(degrees / 45) % 8];
}

/** Look up a weather code and choose its day or night version. */
function describe(code, isDay = true) {
  const [text, icon, sky] = WEATHER_CODES[code] ?? ["Conditions unavailable", "unknown", "cloudy*"];
  const time = isDay ? "-day" : "-night";
  const iconId = { "clear-day": "sun", "clear-night": "moon" }[icon.replace("*", time)] ?? icon.replace("*", time);
  return { text, icon: iconId, sky: sky.replace("*", time) };
}

const placeText = (city) => [city.region, city.country].filter((part) => part && part !== city.name).join(", ");
const sameCity = (a, b) => Boolean(a && b) && a.latitude === b.latitude && a.longitude === b.longitude;

/* 6. DOM HELPERS --------------------------------------------------------------------- */
const $ = (id) => document.getElementById(id);
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Create an element. Text is set with textContent, never innerHTML, so a
 * city name from the API can't be run as HTML.
 */
function el(tag, { className, text, attrs = {}, on = {} } = {}, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  for (const [event, handler] of Object.entries(on)) node.addEventListener(event, handler);
  node.append(...children);
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag); // SVG needs its own namespace
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

function iconEl(name, className = "") {
  const svg = svgEl("svg", { class: className, "aria-hidden": "true" });
  svg.append(svgEl("use", { href: `#i-${name}` }));
  return svg;
}

const setText = (id, text) => { $(id).textContent = text; };
const announce = (message) => setText("status", message);

/** When a focused button disappears, keyboard users need a sensible place to continue from. */
const focusMain = () => $("main").focus({ preventScroll: true });

/* 7. RENDER ------------------------------------------------------------------------------ */
function render() {
  const hasWeather = Boolean(state.weather);

  // Exactly one of these three shows at a time.
  $("empty").hidden = hasWeather || state.loading;
  $("skeleton").hidden = hasWeather || !state.loading;
  $("dashboard").hidden = !hasWeather;
  $("dashboard").setAttribute("aria-busy", state.loading);
  $("progress").hidden = !state.loading;

  renderControls();
  renderPlaces();
  renderAlert();
  if (hasWeather) {
    renderNow();
    renderSun();
    renderHours();
    renderDays();
  }
}

function renderControls() {
  document.documentElement.dataset.theme = state.theme;
  $("theme-toggle").setAttribute("aria-pressed", state.theme === "dark");
  for (const button of document.querySelectorAll("[data-unit]")) {
    button.setAttribute("aria-pressed", button.dataset.unit === state.unit);
  }
}

function renderAlert() {
  $("alert").hidden = !state.error;
  if (!state.error) return;
  setText("alert-title", state.error.title);
  setText("alert-text", state.error.text);
  $("alert-retry").hidden = !state.error.retry;
}

function renderPlaces() {
  $("places").hidden = !state.favourites.length && !state.recents.length;
  $("favourites-group").hidden = !state.favourites.length;
  $("recents-group").hidden = !state.recents.length;

  // Rebuilding the lists removes the focused button, so note it and focus its replacement.
  const focused = document.activeElement?.dataset.place;
  const list = document.activeElement?.closest(".chips")?.id;

  $("favourites-list").replaceChildren(...state.favourites.map((city) => {
    const remove = el("button", {
      className: "chip-remove",
      attrs: { type: "button", "aria-label": `Remove ${city.name} from favourites` },
      on: { click: () => { toggleFavourite(city); focusMain(); } },
    }, iconEl("close"));
    return el("li", { className: "chip" }, cityButton(city), remove);
  }));
  $("recents-list").replaceChildren(...state.recents.map((city) => el("li", { className: "chip" }, cityButton(city))));

  if (focused) document.querySelector(`#${list} [data-place="${focused}"]`)?.focus();
}

function cityButton(city) {
  const button = el("button", {
    text: city.name,
    attrs: { type: "button", "data-place": `${city.latitude},${city.longitude}`, title: [city.name, placeText(city)].filter(Boolean).join(", ") },
    on: { click: () => loadWeather(city) },
  });
  if (sameCity(city, state.city)) button.setAttribute("aria-current", "true");
  return button;
}

function renderNow() {
  const { city, weather } = state;
  const { now, days } = weather;
  const look = describe(now.code, now.isDay);

  setText("city-name", city.name);
  setText("city-region", placeText(city));
  $("now").dataset.sky = look.sky;
  $("now-icon").setAttribute("href", `#i-${look.icon}`);
  setText("now-temp", formatTemp(now.temp));
  setText("now-condition", look.text);
  setText("now-range", days[0] ? `High ${formatTemp(days[0].high)}, low ${formatTemp(days[0].low)}` : "");

  const saved = state.favourites.some((item) => sameCity(item, city));
  $("favourite-toggle").setAttribute("aria-pressed", saved);
  setText("favourite-label", saved ? "In favourites" : "Add to favourites");

  setText("feels-like", formatTemp(now.feelsLike));
  setText("humidity", formatNumber(now.humidity, "%"));
  setText(
    "wind",
    formatNumber(
        state.windUnit === "mph" && Number.isFinite(now.windSpeed)
            ? now.windSpeed * 0.621371
            : now.windSpeed,
        state.windUnit === "mph" ? " mph" : " km/h"
    )
);
  setText("visibility", formatVisibility(now.visibility));
  setText("uv", formatUv(days[0]?.uv));

  const hasDirection = Number.isFinite(now.windDirection);
  setText("wind-direction", hasDirection ? `from ${compass(now.windDirection)}` : "");
  $("wind-arrow").toggleAttribute("hidden", !hasDirection);
  // Point the arrow where the wind is going, like a real windsock.
  if (hasDirection) $("wind-arrow").style.rotate = `${now.windDirection + 180}deg`;

  setText("updated-time", `${clockTime(weather.fetchedAt)}, ${city.name} time`);
  $("updated-time").dateTime = new Date(weather.fetchedAt * 1000).toISOString();
  document.title = `${formatTemp(now.temp)} ${city.name} | Windsock`;
}

/** The sun's path over 24 hours, with a dot at the current time. */
function renderSun() {
  const nowSeconds = Date.now() / 1000;
  const today = state.weather.days[0];
  const arc = $("sun-arc");
  arc.replaceChildren();
  setText("local-time", `${formatTime(nowSeconds, { weekday: "long", day: "numeric", month: "long" }, "en-GB")}, ${clockTime(nowSeconds)} local time`);

  const { sunrise, sunset } = today ?? {};
  const daylight = sunset - sunrise;

  // Near the poles the API reports 0 hours (sun never rises) or 24 hours (never sets).
  if (!Number.isFinite(daylight) || daylight <= 0 || daylight >= DAY_SECONDS) {
    setText("sunrise", MISSING);
    setText("sunset", MISSING);
    setText("daylight", daylight >= DAY_SECONDS ? "Sun stays up all day" : daylight <= 0 ? "Sun stays down all day" : MISSING);
    arc.toggleAttribute("hidden", true);
    return;
  }
  arc.toggleAttribute("hidden", false);

  setText("sunrise", clockTime(sunrise));
  setText("sunset", clockTime(sunset));
  const minutes = Math.round(daylight / 60);
  setText("daylight", `${Math.floor(minutes / 60)} h ${minutes % 60} min`);

  const HORIZON = 98;
  const x = (time) => ((time - today.time) / DAY_SECONDS) * 480;
  const y = (time) => {
    if (time >= sunrise && time <= sunset) return HORIZON - 84 * Math.sin(Math.PI * (time - sunrise) / daylight);
    const nightLength = DAY_SECONDS - daylight;
    const sinceSunset = time > sunset ? time - sunset : time + DAY_SECONDS - sunset;
    return HORIZON + 38 * Math.sin(Math.PI * sinceSunset / nightLength);
  };
  const curve = (from, to) => {
    const points = Array.from({ length: 41 }, (_, i) => from + ((to - from) * i) / 40);
    return points.map((t, i) => `${i ? "L" : "M"}${x(t).toFixed(1)} ${y(t).toFixed(1)}`).join("");
  };

  const position = Math.min(Math.max(nowSeconds, today.time), today.time + DAY_SECONDS);
  const isDown = position < sunrise || position > sunset;
  arc.append(
    svgEl("line", { class: "arc-horizon", x1: 0, x2: 480, y1: HORIZON, y2: HORIZON }),
    svgEl("path", { class: "arc-night", d: curve(today.time, sunrise) }),
    svgEl("path", { class: "arc-night", d: curve(sunset, today.time + DAY_SECONDS) }),
    svgEl("path", { class: "arc-day", d: curve(sunrise, sunset) }),
    svgEl("circle", { class: `arc-sun${isDown ? " is-down" : ""}`, cx: x(position), cy: y(position), r: isDown ? 8 : 12 }),
  );
}

function renderHours() {
  const { hours } = state.weather;
  $("hourly-empty").hidden = hours.length > 0;
  $("hourly-scroll").hidden = hours.length === 0;
  if (!hours.length) return;

  // Fill the panel on wide screens; scroll sideways on narrow ones.
  const column = Math.max(50, $("hourly-scroll").clientWidth / hours.length);
  const HEIGHT = 226, TOP = 112, BOTTOM = 172;
  const temps = hours.map((hour) => hour.temp);
  const min = Math.min(...temps);
  const range = Math.max(Math.max(...temps) - min, 4); // stops a 1° change looking dramatic
  const points = hours.map((hour, i) => ({
    x: (i + 0.5) * column,
    y: BOTTOM - ((hour.temp - min) / range) * (BOTTOM - TOP),
  }));

  // The list carries every value as text; the line drawn on it is decoration for the eye.
  $("hourly-list").style.setProperty("--col", `${column}px`);
  $("hourly-list").replaceChildren(...hours.map((hour, i) => {
    const look = describe(hour.code, hour.isDay);
    const isNow = i === 0;
    const rain = formatNumber(hour.rain, "%");
    const item = el("li", { className: `hour${hour.isDay ? "" : " is-night"}${isNow ? " is-now" : ""}` },
      el("time", {
        text: isNow ? "Now" : formatTime(hour.time, { hour: "numeric" }),
        attrs: { datetime: new Date(hour.time * 1000).toISOString() },
      }),
      iconEl(look.icon),
      el("span", { className: "visually-hidden", text: `${look.text}, ` }),
      el("span", { className: "hour-temp", text: formatTemp(hour.temp) }),
      el("span", { className: `hour-rain${hour.rain >= 50 ? " is-likely" : ""}` },
        el("span", { className: "visually-hidden", text: ", chance of rain or snow " }), rain),
    );
    item.title = look.text;
    item.style.setProperty("--y", `${points[i].y}px`);
    return item;
  }));

  const line = points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("");
  const area = `${line}L${points.at(-1).x} ${BOTTOM + 14}L${points[0].x} ${BOTTOM + 14}Z`;
  const width = column * hours.length;
  $("hourly-track").style.width = `${width}px`;
  const svg = $("hourly-line");
  svg.setAttribute("width", width);
  svg.setAttribute("height", HEIGHT);
  svg.replaceChildren(
    svgEl("path", { class: "line-area", d: area }),
    svgEl("path", { class: "line-path", d: line }),
    svgEl("circle", { class: "line-dot", cx: points[0].x, cy: points[0].y, r: 6 }),
  );
}

function renderDays() {
  const { days } = state.weather;
  $("daily-empty").hidden = days.length > 0;
  $("daily-list").hidden = days.length === 0;
  if (!days.length) return;

  // All seven bars share one scale, so their positions can be compared.
  const coldest = Math.min(...days.map((day) => day.low));
  const range = Math.max(Math.max(...days.map((day) => day.high)) - coldest, 1);
  const todayKey = dateKey(Date.now() / 1000);

  $("daily-list").replaceChildren(...days.map((day) => {
    const look = describe(day.code);
    const noon = day.time + DAY_SECONDS / 2; // stays on the right date when clocks change
    const isToday = dateKey(noon) === todayKey;
    const rangeEl = el("div", { className: "day-range" },
      el("span", { className: "day-high" }, el("span", { className: "visually-hidden", text: "High " }), formatTemp(day.high)),
      el("span", { className: "day-bar" }),
      el("span", { className: "day-low" }, el("span", { className: "visually-hidden", text: "Low " }), formatTemp(day.low)),
    );
    rangeEl.style.setProperty("--lo", (day.low - coldest) / range);
    rangeEl.style.setProperty("--hi", (day.high - coldest) / range);

    return el("li", { className: `day${isToday ? " is-today" : ""}` },
      el("span", { className: "day-name", text: isToday ? "Today" : formatTime(noon, { weekday: "long" }) }),
      el("span", { className: "day-date", text: formatTime(noon, { day: "numeric", month: "short" }, "en-GB") }),
      iconEl(look.icon, "day-icon"),
      el("span", { className: "day-condition", text: look.text }),
      el("span", { className: "day-rain", text: `${formatNumber(day.rain, "%")} rain or snow` }),
      rangeEl,
    );
  }));
}

/* 8. ACTIONS --------------------------------------------------------------------------------- */
/** Turn any error into words that say what happened and what to do next. */
function explainError(error, cityName) {
  const still = state.weather ? ` ${state.city.name} is still shown below.` : "";
  const messages = {
    offline: ["You're offline", "Check your internet connection, then try again."],
    network: ["Couldn't reach the weather service", "Check your connection or any ad blocker, then try again."],
    timeout: ["The weather service is taking too long", "It may be busy. Try again in a moment."],
    busy: ["Too many requests", "The free weather service has a limit. Wait a minute, then try again."],
    server: ["The weather service has a problem", "This is on their side. Try again in a few minutes."],
    "bad-data": ["Weather data isn't available", `The service sent an incomplete answer for ${cityName}. Try again, or pick another city.`],
    "not-found": [`No city found for “${cityName}”`, "Check the spelling, or search for the nearest larger city."],
  };
  const [title, text] = messages[error.kind] ?? ["Couldn't load the weather", "Try again, or pick another city."];
  if (!(error instanceof ApiError)) console.error(error); // a bug in our code: keep the details
  return { title, text: text + still };
}

/**
 * Only the newest request may change the page. Each new request cancels the
 * one before it. Checking `signal.aborted` after every await also catches a
 * reply that had already arrived when it was cancelled.
 */
let activeRequest = null;

function startRequest() {
  activeRequest?.abort();
  activeRequest = new AbortController();
  return activeRequest.signal;
}

/** Shared loading and error handling. `job` does the work and receives the signal. */
async function runRequest(label, job) {
  const signal = startRequest();
  state.loading = true;
  state.error = null;
  announce(`Loading weather for ${label}`);
  render();

  try {
    const { city, weather } = await job(signal);
    if (signal.aborted) return; // a newer request has taken over
    state.city = city;
    state.weather = weather;
    rememberCity(city);
    announce(`${city.name}: ${formatTemp(weather.now.temp)}, ${describe(weather.now.code).text}`);
  } catch (error) {
    if (signal.aborted) return;
    state.error = {
      ...explainError(error, label),
      retry: error.kind === "not-found" ? null : () => runRequest(label, job),
    };
    announce("");
  }
  state.loading = false;
  render();
}

function loadWeather(city) {
  return runRequest(city.name, async (signal) => ({ city, weather: await getWeather(city, signal) }));
}

/** Used when someone presses Search without choosing a suggestion: take the best match. */
function loadByName(name) {
  return runRequest(name, async (signal) => {
    const [city] = await searchCities(name, signal, 1);
    if (!city) throw new ApiError("not-found");
    return { city, weather: await getWeather(city, signal) };
  });
}

function rememberCity(city) {
  state.recents = [city, ...state.recents.filter((item) => !sameCity(item, city))].slice(0, MAX_RECENTS);
  writeStorage("recents", state.recents);
}

function toggleFavourite(city) {
  const isSaved = state.favourites.some((item) => sameCity(item, city));
  if (!isSaved && state.favourites.length >= MAX_FAVOURITES) {
    state.error = { title: `You already have ${MAX_FAVOURITES} favourites`, text: "Remove one to make room for another.", retry: null };
    render();
    return;
  }
  state.favourites = isSaved
    ? state.favourites.filter((item) => !sameCity(item, city))
    : [...state.favourites, city];
  writeStorage("favourites", state.favourites);
  announce(isSaved ? `${city.name} removed from favourites` : `${city.name} added to favourites`);
  render();
}

function setUnit(unit) {
  state.unit = unit; // no new request: the stored Celsius values are converted
  writeStorage("unit", unit);
  render();
}

function toggleTheme() {
  state.theme = state.theme === "dark" ? "light" : "dark";
  writeStorage("theme", state.theme);
  renderControls();
}

/* 9. SEARCH BOX --------------------------------------------------------------------------------- */
const searchBox = {
  results: [],
  active: -1,       // highlighted suggestion, -1 for none
  query: "",        // the text these results belong to
  timer: null,
  request: null,
};

const cleanQuery = () => $("search-input").value.trim().replace(/\s+/g, " ");

/** Stop any waiting or running suggestion search and hide the list. */
function closeSuggestions() {
  clearTimeout(searchBox.timer);
  searchBox.request?.abort();
  searchBox.results = [];
  searchBox.active = -1;
  searchBox.query = "";
  drawSuggestions();
}

function drawSuggestions(message = "") {
  const input = $("search-input");
  const isOpen = searchBox.results.length > 0;
  $("suggest-panel").hidden = !isOpen && !message;
  $("suggest-message").hidden = !message;
  setText("suggest-message", message);
  input.setAttribute("aria-expanded", isOpen);

  $("suggestions").replaceChildren(...searchBox.results.map((city, i) => el("li", {
    className: "suggestion",
    attrs: { id: `suggestion-${i}`, role: "option", "aria-selected": i === searchBox.active },
    on: {
      mousedown: (event) => event.preventDefault(), // keep focus in the input
      click: () => chooseCity(city),
    },
  },
    el("span", { className: "suggestion-name", text: city.name }),
    el("span", { className: "suggestion-place", text: placeText(city) }),
  )));

  if (searchBox.active >= 0) {
    input.setAttribute("aria-activedescendant", `suggestion-${searchBox.active}`);
    $(`suggestion-${searchBox.active}`).scrollIntoView({ block: "nearest" });
  } else {
    input.removeAttribute("aria-activedescendant");
  }
}

function onSearchInput() {
  closeSuggestions(); // results for the old text no longer apply
  const query = cleanQuery();
  if (query.length < 2) return; // the API ignores single letters
  // "Debounce": each key press resets this timer, so we search once, after a pause.
  searchBox.timer = setTimeout(() => suggest(query), TYPING_DELAY);
}

async function suggest(query) {
  const request = new AbortController();
  searchBox.request = request;
  drawSuggestions("Searching…");
  try {
    const results = await searchCities(query, request.signal);
    if (request.signal.aborted) return;
    searchBox.results = results;
    searchBox.query = query;
    drawSuggestions(results.length ? "" : `No places match “${query}”. Check the spelling.`);
    announce(results.length ? `${results.length} suggestions. Use the up and down arrow keys.` : "No matching places");
  } catch (error) {
    if (request.signal.aborted) return;
    drawSuggestions(`${explainError(error, query).title}. Press Search to try again.`);
  }
}

function chooseCity(city) {
  $("search-input").value = "";
  closeSuggestions();
  loadWeather(city);
}

function onSearchKeydown(event) {
  const count = searchBox.results.length;
  if (event.key === "Escape") {
    closeSuggestions();
  } else if (count && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    event.preventDefault(); // stop the text cursor moving
    const step = event.key === "ArrowDown" ? 1 : -1;
    searchBox.active = searchBox.active < 0 && step < 0 ? count - 1 : (searchBox.active + step + count) % count;
    drawSuggestions();
  }
}

function onSearchSubmit(event) {
  event.preventDefault(); // a form normally reloads the page
  const query = cleanQuery();
  if (query.length < 2) {
    drawSuggestions("Type at least two letters of a city name.");
    $("search-input").focus();
    return;
  }
  const { results, active } = searchBox;
  if (results.length && searchBox.query === query) {
    chooseCity(results[Math.max(active, 0)]);
  } else {
    closeSuggestions();
    loadByName(query);
  }
}

/* 10. START ----------------------------------------------------------------------------------------- */
function start() {
  state.unit = readStorage("unit", "c") === "f" ? "f" : "c";
  state.favourites = readCities("favourites", MAX_FAVOURITES);
  state.recents = readCities("recents", MAX_RECENTS);

  $("starter-list").replaceChildren(...STARTER_CITIES.map((name) => el("li", { className: "chip" },
    el("button", { text: name.split(",")[0], attrs: { type: "button" }, on: { click: () => { loadByName(name); focusMain(); } } }))));

  $("search-form").addEventListener("submit", onSearchSubmit);
  $("search-input").addEventListener("input", onSearchInput);
  $("search-input").addEventListener("keydown", onSearchKeydown);
  $("search-form").addEventListener("focusout", (event) => {
    if (!$("search-form").contains(event.relatedTarget)) closeSuggestions();
  });

  for (const button of document.querySelectorAll("[data-unit]")) {
    button.addEventListener("click", () => setUnit(button.dataset.unit));
  }
  $("theme-toggle").addEventListener("click", toggleTheme);
  $("favourite-toggle").addEventListener("click", () => toggleFavourite(state.city));
  $("refresh").addEventListener("click", () => loadWeather(state.city));
  $("clear-recents").addEventListener("click", () => {
    state.recents = [];
    writeStorage("recents", []);
    render();
    focusMain(); // the button is gone, so move focus somewhere useful
  });
  $("alert-retry").addEventListener("click", () => state.error?.retry?.());
  $("alert-close").addEventListener("click", () => { state.error = null; render(); });

  // Refit the hourly chart when the panel changes size.
  new ResizeObserver(() => { if (state.weather) renderHours(); }).observe($("main"));
  // Keep the local clock and the sun's position right while the page is open.
  setInterval(() => { if (state.weather) renderSun(); }, 60000);

  render();
  if (state.recents.length) loadWeather(state.recents[0]);
}

start();

function setWindUnit(unit) {
    state.windUnit = unit;
    writeStorage("windUnit", unit);

    $("wind-kmh").setAttribute("aria-pressed", unit === "kmh");
    $("wind-mph").setAttribute("aria-pressed", unit === "mph");

    render();
}

$("wind-kmh").addEventListener("click", () => {
    setWindUnit("kmh");
});

$("wind-mph").addEventListener("click", () => {
    setWindUnit("mph");
});

setWindUnit(readStorage("windUnit", "kmh") === "mph" ? "mph" : "kmh");
