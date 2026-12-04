"use strict";

// Keep the two keyless Open-Meteo endpoints in one place.
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const CACHE_PREFIX = "my-city-weather:";
const RECENT_CITIES_KEY = "my-city-weather:recent-cities";
const UNIT_KEY = "my-city-weather:unit";
const CACHE_MAX_AGE = 30 * 60 * 1000;

const form = document.querySelector("#search-form");
const cityInput = document.querySelector("#city-input");
const searchButton = document.querySelector("#search-button");
const message = document.querySelector("#message");
const resultsElement = document.querySelector("#search-results");
const recentSection = document.querySelector("#recent-section");
const recentCitiesElement = document.querySelector("#recent-cities");
const weatherView = document.querySelector("#weather-view");
const currentCard = document.querySelector("#current-card");
const unitToggle = document.querySelector("#unit-toggle");
const forecastList = document.querySelector("#forecast-list");

let temperatureUnit = localStorage.getItem(UNIT_KEY) === "fahrenheit" ? "fahrenheit" : "celsius";
let visibleWeather = null;
let activeRequest = null;

// Convert WMO weather codes into the Persian label and icon used by every weather card.
function weatherInfo(code) {
  const groups = [
    [[0], "صاف", "☀️"],
    [[1, 2], "کمی ابری", "🌤️"],
    [[3], "ابری", "☁️"],
    [[45, 48], "مه", "🌫️"],
    [[51, 53, 55, 56, 57], "نم‌نم باران", "🌦️"],
    [[61, 63, 65, 66, 67], "باران", "🌧️"],
    [[71, 73, 75, 77], "برف", "🌨️"],
    [[80, 81, 82], "رگبار باران", "🌧️"],
    [[85, 86], "رگبار برف", "🌨️"],
    [[95, 96, 99], "رعد و برق", "⛈️"],
  ];
  const group = groups.find(([codes]) => codes.includes(Number(code)));
  return group ? { label: group[1], icon: group[2] } : { label: "نامشخص", icon: "❔" };
}

// Format a number with Persian digits and a controlled number of decimal places.
function formatNumber(value, maximumFractionDigits = 0) {
  return new Intl.NumberFormat("fa-IR", { maximumFractionDigits }).format(value);
}

// Convert Open-Meteo feature codes into short Persian labels that clarify similar search results.
function placeType(featureCode) {
  const labels = {
    PPLC: "پایتخت کشور",
    PPLA: "مرکز استان",
    PPL: "شهر یا آبادی",
    PPLX: "بخش یا محله",
    PPLL: "مکان مسکونی",
  };
  return labels[featureCode] || "مکان ثبت‌شده";
}

// Display a Celsius value in the selected unit without making another request.
function formatTemperature(celsius) {
  const value = temperatureUnit === "fahrenheit" ? (celsius * 9) / 5 + 32 : celsius;
  const unit = temperatureUnit === "fahrenheit" ? "°F" : "°C";
  return `${formatNumber(value, 1)}${unit}`;
}

// Turn a cache timestamp into a short Persian relative-time message.
function cacheAgeText(savedAt) {
  const minutes = Math.max(0, Math.floor((Date.now() - savedAt) / 60000));
  return minutes === 0 ? "همین حالا" : `${formatNumber(minutes)} دقیقه پیش`;
}

// Show a status message in the page instead of using alert().
function setMessage(text = "", type = "") {
  message.textContent = text;
  message.className = `message${type ? ` is-${type}` : ""}`;
}

// Disable or enable the form while a request is in progress to avoid duplicate requests.
function setLoading(isLoading) {
  searchButton.disabled = isLoading;
  cityInput.disabled = isLoading;
  searchButton.textContent = isLoading ? "در حال جست‌وجو..." : "جست‌وجو";
}

// Build cache keys from coordinates so alternate city names share the same weather data.
function cacheKey(place) {
  return `${CACHE_PREFIX}${Number(place.latitude).toFixed(4)},${Number(place.longitude).toFixed(4)}`;
}

// Read cached data defensively so malformed localStorage cannot break the app.
function readCache(place) {
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey(place)));
    return cached?.savedAt && cached?.data ? cached : null;
  } catch {
    localStorage.removeItem(cacheKey(place));
    return null;
  }
}

// Store a weather response together with the time it was received.
function saveCache(place, data) {
  const cached = { savedAt: Date.now(), data };
  localStorage.setItem(cacheKey(place), JSON.stringify(cached));
  return cached;
}

// Return up to five valid recently viewed cities.
function getRecentCities() {
  try {
    const cities = JSON.parse(localStorage.getItem(RECENT_CITIES_KEY));
    return Array.isArray(cities) ? cities.filter((city) => city?.name && Number.isFinite(city.latitude) && Number.isFinite(city.longitude)) : [];
  } catch {
    return [];
  }
}

// Move the selected city to the front of the recent list and keep only five entries.
function saveRecentCity(place) {
  const uniqueKey = cacheKey(place);
  const cities = getRecentCities().filter((city) => cacheKey(city) !== uniqueKey);
  cities.unshift({ name: place.name, country: place.country || "", admin1: place.admin1 || "", latitude: place.latitude, longitude: place.longitude });
  localStorage.setItem(RECENT_CITIES_KEY, JSON.stringify(cities.slice(0, 5)));
  renderRecentCities();
}

// Render recent-city buttons so weather can be loaded without another geocoding search.
function renderRecentCities() {
  const cities = getRecentCities();
  recentCitiesElement.replaceChildren();
  recentSection.hidden = cities.length === 0;
  cities.forEach((place) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "recent-city";
    button.textContent = place.country ? `${place.name}، ${place.country}` : place.name;
    button.addEventListener("click", () => loadWeather(place));
    recentCitiesElement.append(button);
  });
}

// Turn geocoding matches into selectable city buttons.
function renderSearchResults(places) {
  resultsElement.replaceChildren();
  places.forEach((place) => {
    const button = document.createElement("button");
    const title = document.createElement("strong");
    const details = document.createElement("small");
    const meta = document.createElement("small");
    button.type = "button";
    button.className = "place-option";
    title.textContent = place.name;
    details.textContent = [place.admin1, place.country].filter(Boolean).join("، ") || "مکان ثبت‌شده";
    meta.className = "place-meta";
    meta.textContent = `${placeType(place.feature_code)} · مختصات: ${formatNumber(place.latitude, 4)}، ${formatNumber(place.longitude, 4)}`;
    button.append(title, details, meta);
    button.addEventListener("click", () => loadWeather(place));
    resultsElement.append(button);
  });
}

// Send the city name to the geocoding endpoint and return its JSON response.
async function searchCities(name, signal) {
  const parameters = new URLSearchParams({ name, count: "5", language: "fa" });
  const response = await fetch(`${GEOCODING_URL}?${parameters}`, { signal });
  if (!response.ok) throw new Error("geocoding-request-failed");
  return response.json();
}

// Request only the weather fields required by the assignment.
async function fetchWeather(place, signal) {
  const parameters = new URLSearchParams({
    latitude: place.latitude,
    longitude: place.longitude,
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: "7",
  });
  const response = await fetch(`${FORECAST_URL}?${parameters}`, { signal });
  if (!response.ok) throw new Error("forecast-request-failed");
  return response.json();
}

// Render every weather card from the latest valid data; unit changes reuse this function.
function renderWeather(place, data, source, savedAt) {
  const current = data.current;
  const daily = data.daily;
  if (!current || !daily?.time?.length) throw new Error("invalid-weather-data");

  const currentWeather = weatherInfo(current.weather_code);
  document.querySelector("#location-name").textContent = place.name;
  document.querySelector("#location-country").textContent = [place.admin1, place.country].filter(Boolean).join("، ");
  document.querySelector("#current-icon").textContent = currentWeather.icon;
  document.querySelector("#current-temperature").textContent = formatTemperature(current.temperature_2m);
  document.querySelector("#current-description").textContent = currentWeather.label;
  document.querySelector("#apparent-temperature").textContent = formatTemperature(current.apparent_temperature);
  document.querySelector("#humidity").textContent = `${formatNumber(current.relative_humidity_2m)}٪`;
  document.querySelector("#wind-speed").textContent = `${formatNumber(current.wind_speed_10m, 1)} کیلومتر بر ساعت`;
  currentCard.classList.toggle("is-night", Number(current.is_day) === 0);
  unitToggle.textContent = temperatureUnit === "celsius" ? "تغییر به °F" : "تغییر به °C";
  unitToggle.setAttribute("aria-label", temperatureUnit === "celsius" ? "نمایش دما بر حسب فارنهایت" : "نمایش دما بر حسب سلسیوس");

  forecastList.replaceChildren();
  daily.time.slice(0, 7).forEach((date, index) => {
    const weather = weatherInfo(daily.weather_code?.[index]);
    const card = document.createElement("article");
    card.className = "forecast-card";
    const weekday = index === 0 ? "امروز" : new Date(`${date}T12:00:00`).toLocaleDateString("fa-IR", { weekday: "long" });
    card.innerHTML = `
      <p class="forecast-day">${weekday}</p>
      <span class="forecast-icon" aria-label="${weather.label}" role="img">${weather.icon}</span>
      <p class="temperatures"><span class="temperature-high">بیشینه: ${formatTemperature(daily.temperature_2m_max?.[index])}</span><span class="temperature-low">کمینه: ${formatTemperature(daily.temperature_2m_min?.[index])}</span></p>
      <p class="precipitation">بارش: ${formatNumber(daily.precipitation_probability_max?.[index] ?? 0)}٪</p>`;
    forecastList.append(card);
  });

  const timeText = source === "cache" ? `از حافظهٔ موقت - ${cacheAgeText(savedAt)}` : `به‌روزرسانی: ${new Date(current.time).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" })}`;
  document.querySelector("#forecast-time").textContent = timeText;
  weatherView.hidden = false;
  visibleWeather = { place, data, source, savedAt };
}

// Load weather from fresh cache or the live API, with stale cache as a network fallback.
async function loadWeather(place) {
  resultsElement.replaceChildren();
  activeRequest?.abort();
  const controller = new AbortController();
  activeRequest = controller;
  setLoading(true);
  setMessage("در حال دریافت وضعیت هوا...");
  const cached = readCache(place);
  try {
    if (cached && Date.now() - cached.savedAt < CACHE_MAX_AGE) {
      renderWeather(place, cached.data, "cache", cached.savedAt);
      setMessage(`داده از حافظهٔ موقت آمده است (${cacheAgeText(cached.savedAt)}).`);
    } else {
      const data = await fetchWeather(place, controller.signal);
      const saved = saveCache(place, data);
      renderWeather(place, data, "network", saved.savedAt);
      setMessage("دادهٔ هوا با موفقیت به‌روزرسانی شد.");
    }
    saveRecentCity(place);
  } catch (error) {
    if (error.name === "AbortError") return;
    if (cached) {
      renderWeather(place, cached.data, "cache", cached.savedAt);
      setMessage("ارتباط با سرویس برقرار نشد؛ دادهٔ قدیمی نمایش داده می‌شود.", "warning");
    } else {
      setMessage("دریافت وضعیت هوا ناموفق بود. اتصال اینترنت یا سرویس را بررسی و دوباره تلاش کنید.", "error");
    }
  } finally {
    if (activeRequest === controller) setLoading(false);
  }
}

// Validate a submitted city name, then handle zero, one, or many geocoding matches.
async function handleSearch(event) {
  event.preventDefault();
  const name = cityInput.value.trim();
  resultsElement.replaceChildren();
  if (!name) {
    setMessage("لطفاً نام یک شهر را وارد کنید.", "error");
    cityInput.focus();
    return;
  }
  activeRequest?.abort();
  const controller = new AbortController();
  activeRequest = controller;
  setLoading(true);
  setMessage("در حال پیدا کردن شهر...");
  try {
    const response = await searchCities(name, controller.signal);
    const places = response.results;
    if (!Array.isArray(places) || places.length === 0) {
      setMessage("شهری با این نام پیدا نشد.", "error");
    } else if (places.length === 1) {
      await loadWeather(places[0]);
    } else {
      renderSearchResults(places);
      setMessage("چند شهر پیدا شد؛ لطفاً شهر موردنظر را انتخاب کنید.");
    }
  } catch (error) {
    if (error.name !== "AbortError") setMessage("جست‌وجوی شهر ناموفق بود. اتصال اینترنت یا سرویس را بررسی و دوباره تلاش کنید.", "error");
  } finally {
    if (activeRequest === controller) setLoading(false);
  }
}

// Persist the selected unit and rerender the visible data without another API request.
function toggleUnit() {
  temperatureUnit = temperatureUnit === "celsius" ? "fahrenheit" : "celsius";
  localStorage.setItem(UNIT_KEY, temperatureUnit);
  if (visibleWeather) renderWeather(visibleWeather.place, visibleWeather.data, visibleWeather.source, visibleWeather.savedAt);
}

form.addEventListener("submit", handleSearch);
unitToggle.addEventListener("click", toggleUnit);
renderRecentCities();
