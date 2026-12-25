# Windsock: Smart Weather Dashboard

A responsive weather dashboard for cities worldwide, built with HTML, CSS and vanilla JavaScript. It gets live weather from the Open-Meteo API, with no framework, build step or API key.

<!-- After deployment, remove the comment markers around the next line:
**Live demo:** https://zoyadev-123.github.io/weather-dashboard/
-->

## Screenshots

![Windsock Dashboard](pic1.PNG)

![Windsock Weather Details](pic2.PNG)

![Windsock Weather Forecast](pic3.PNG)

## Overview

Search for a city and Windsock shows its current weather, the next 24 hours and a seven-day forecast, all in that city's local time.

The main goal was to practise working with a real API: sending requests, processing JSON, and handling slow, failed or outdated responses.

**About this project:** This is an AI-assisted, frontend-only learning project. The initial version was built with an AI assistant. I then added the wind speed unit switch myself and tested the app manually in Chrome. It has no backend or database, and the forecasts come from Open-Meteo, not from any AI feature in this app.

## Main features

**Weather**
- Current temperature, conditions, feels-like temperature, humidity, wind, visibility and the day's highest UV index
- 24-hour forecast with a temperature line and the chance of rain or snow
- Seven-day forecast with daily highs and lows on a shared scale
- Sunrise, sunset and daylight length, with a curve showing the sun's position

**Search and saved cities**
- City suggestions with region and country, to tell apart places with the same name
- Up to 6 recent searches and 12 favourite cities

**Preferences and usability**
- Celsius and Fahrenheit switch
- km/h and mph switch
- Dark and light mode
- Loading, empty and error states
- Keyboard-friendly search, visible focus styles and reduced-motion support
- Layouts for desktop, tablet and mobile

## Technologies used

| Technology | Used for |
| --- | --- |
| HTML5 | Semantic structure, accessible controls and an SVG icon set |
| CSS3 | Grid, Flexbox, custom properties for themes, and responsive layouts |
| JavaScript (ES6+) | Application state, API calls and page updates |
| Fetch API and AbortController | Network requests, timeouts and cancellation |
| LocalStorage | Preferences, favourites and recent cities, saved in the browser |
| Intl.DateTimeFormat | Dates and times in the selected city's timezone |
| Google Fonts | The Overpass typeface |

## API integration

Windsock uses two public Open-Meteo endpoints. Neither needs an API key for non-commercial use.

| API | Endpoint | Purpose |
| --- | --- | --- |
| [Geocoding API](https://open-meteo.com/en/docs/geocoding-api) | `https://geocoding-api.open-meteo.com/v1/search` | Turns a city name into coordinates |
| [Weather Forecast API](https://open-meteo.com/en/docs) | `https://api.open-meteo.com/v1/forecast` | Returns current, hourly and daily weather for those coordinates |

Two settings keep the times correct:

- `timezone=auto` makes each forecast day start at midnight in the selected city.
- `timeformat=unixtime` returns exact moments, which the app displays in the city's timezone.

### Request and response workflow

```mermaid
flowchart TD
    A[User types a city name] --> B[Wait 300 ms for a pause in typing]
    B --> C[Geocoding API]
    C --> D[Show matching cities]
    D --> E[User selects a city]
    E --> F[Cancel any older weather request]
    F --> G[Weather Forecast API]
    G --> H{Usable response?}
    H -- Yes --> I[Convert JSON and update state]
    I --> J[Render the dashboard]
    H -- No --> K[Show an error message]
    K --> L[Offer Try again where useful]
    L --> F
```

The 300 ms wait is called **debouncing**. It avoids sending a request for every key press.

## How the JavaScript works

### Asynchronous requests

API replies take time to arrive. `async` and `await` let a function wait for a reply without freezing the page:

```js
async function loadCity(city, signal) {
  const weather = await getWeather(city, signal);
  return { city, weather };
}
```

*Simplified from `script.js`.*

### JSON processing

Open-Meteo returns separate lists for time, temperature and other values. The `parseWeather()` function joins them into objects that are easier to use:

```js
// From the API
{ time: [t0, t1], temperature_2m: [18, 19] }

// Used by the app
[{ time: t0, temp: 18 }, { time: t1, temp: 19 }]
```

Missing values appear as a dash. If the hourly or daily forecast is missing, that section shows a message and the rest of the page still works.

### Request cancellation

If a user selects Hyderabad and then Multan, Hyderabad's reply could arrive last and replace the correct result. Windsock prevents this in two ways:

1. A new weather request cancels the previous one with `AbortController`.
2. After each reply, the app checks `signal.aborted` and ignores results that are no longer needed.

```js
activeRequest?.abort();
activeRequest = new AbortController();
```

### Error handling and network recovery

`fetch()` does not treat responses such as 404 or 500 as errors, so the app checks `response.ok` itself.

| Situation | What the user sees |
| --- | --- |
| City not found | A message suggesting a spelling check or a larger nearby city |
| Offline or connection failure | A message about checking the connection |
| No reply within 12 seconds | A message that the service is taking too long |
| Rate limit or server error | A message to wait and try again |
| Incomplete or invalid data | A message that weather data isn't available |

If a city is already on screen, it stays there when a new request fails. After a failed weather request, **Try again** repeats it once the connection is back. The app does not retry automatically.

### Wind speed unit switch

I added this feature after the initial version. It involved changes to all three files:

- **HTML and CSS:** the km/h and mph controls and their styling
- **JavaScript:** the conversion calculation, event listeners and dynamic rendering
- **LocalStorage:** remembering the selected unit after a reload

## Folder structure

```text
weather-dashboard/
├── index.html        # Page structure and SVG icons
├── style.css         # Themes, layout and responsive styles
├── script.js         # State, API calls, rendering and events
├── README.md         # Project documentation
├── screenshot.png    # To be added
└── screenshot-2.png  # To be added
```

## Run it locally

You need a modern browser and an internet connection. There is nothing to install.

```bash
git clone https://github.com/zoyadev-123/weather-dashboard.git
cd weather-dashboard
```

Open `index.html` in your browser, or use a local server such as the Live Server extension in VS Code. If you have Python installed, you can also run:

```bash
python -m http.server 8000
```

Then visit `http://localhost:8000`.

## Testing

The project was checked in two separate ways.

| | Automated checks | Manual checks |
| --- | --- | --- |
| **Version** | Initial version, before the wind unit switch | Version with the wind unit switch |
| **Run by** | AI assistant, during development | Zoya Zahoor |
| **Data** | Saved API responses and simulated failures | Live Open-Meteo API |
| **Browser** | Chrome | Chrome |
| **Result** | 41 of 41 checks passed | All areas listed below checked |

**Automated checks covered** search, keyboard selection, temperature units, themes, saved cities, city timezones, late replies, missing data, simulated API errors and page widths from 320 to 1360 px. The test script is not included in this repository.

**Manual checks covered:**
- Live weather API integration
- International city search
- Temperature conversion
- Favourites
- Dark mode
- Invalid city handling
- Offline network simulation and network recovery
- Mobile responsiveness

### Limitations

- The wind speed unit switch is not covered by the automated checks.
- Firefox, Safari and screen readers have not been tested.
- The app needs an internet connection and does not store forecasts for offline use.
- Favourites and preferences stay in one browser and do not sync between devices.
- Availability and accuracy depend on Open-Meteo, and its free service has request limits.

## What I learned

- Reading API documentation and building requests with query parameters
- Using `async`/`await`, `try`/`catch` and the Fetch API
- Turning nested JSON into a simpler structure for the interface
- Preventing outdated responses from replacing newer ones
- Writing error messages that explain what to do next
- Managing application state and saving preferences in LocalStorage
- Displaying dates correctly across timezones
- Extending an existing codebase with a feature of my own

## Future improvements

- Add automated tests to the repository, including the wind unit switch
- Test in Firefox, Safari and with a screen reader
- Add an optional "use my location" button
- Show the current temperature beside each favourite city
- Rebuild the interface with React components

## Attribution and licensing

- **Weather data:** [Weather data by Open-Meteo.com](https://open-meteo.com/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Windsock rounds some values and converts units.
- **Location data:** Open-Meteo's Geocoding API uses [GeoNames](https://www.geonames.org/) data, also licensed under CC BY 4.0.
- **API use:** The free API is for non-commercial use. See the [Open-Meteo terms](https://open-meteo.com/en/terms).
- **Source code:** No licence has been chosen for this repository's code yet.

## Developer

**Zoya Zahoor**
BS Information Technology, Bahauddin Zakariya University

[GitHub](https://github.com/zoyadev-123) | [LinkedIn](https://www.linkedin.com/in/zoya-zahoor/)