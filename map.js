/**
 * Op zoek naar de website?
 * Bezoek https://basgroot.github.io/bekendmakingen/?in=Hoorn
 *
 * This function is called by Google Maps API, after loading the library. Function name is sent as query parameter.
 * @returns {void}
 */
window.initMap = async function initMap() {
    const { AdvancedMarkerElement } = await google.maps.importLibrary("marker");

    const appState = {
        // The map itself:
        "map": null,
        // Periods
        "periods": null,
        "periodsByKey": new Map(),
        "recentDays": null,
        // Municipalities, provinces and water boards (locations.json)
        "municipalities": null,
        // The selected (or initial) municipality:
        "activeMunicipality": "Hoorn",
        // Did the page open without ?in=? Then the canonical URL is the homepage, not the
        // municipality picked by geolocation (see updateCanonicalUrl):
        "isOpenedWithoutMunicipality": !globalThis.URLSearchParams || !new globalThis.URLSearchParams(globalThis.location.search).has("in"),
        // The zoom level when starting the app:
        "initialZoomLevel": 16,
        // The same for a province or water board, which covers a much larger area:
        "initialZoomLevelRegion": 11,
        // The initial period to show:
        "initialPeriod": null,
        // The marker objects of the municipalities, provinces and water boards that have been in view:
        "municipalityMarkers": [],
        // The names of the other ones, see addMunicipalityMarkersInView:
        "municipalitiesWithoutMarker": [],
        // The location whose marker is hidden, or an empty string:
        "hiddenMunicipality": "",
        // True while the next chunk of these markers is scheduled:
        "isAddingMunicipalityMarkers": false,
        // The location whose coat of arms is the favicon (see updateFavicon):
        "faviconMunicipality": null,
        // The locations of which publications are shown: the active one and, for a municipality, its province and water boards.
        "sources": [],
        // Rings of the boundary of the active municipality, to select the publications of its province and water boards:
        "boundary": null,
        // The smallest box around that boundary, see removeDistantLocations:
        "boundaryBox": null,
        // The list with markers on the map:
        "markersArray": [],
        // The markers outside the screen, to be shown after becoming visible (scroll):
        "delayedMarkersArray": [],
        // The publications to display:
        "publicationsArray": [],
        // Index of the keys of publicationsArray (see getPublicationKey), to
        // skip duplicates when the live request overlaps the history files:
        "loadedUrlDocs": new Set(),
        // Day (in ms since 1970) that the zIndex of the markers of the current
        // view counts from. Set by the first marker, reset by setPublications:
        "zIndexOriginTime": null,
        // Index of the coordinates already taken by a marker, either placed or
        // queued in delayedMarkersArray. Mirrors those two arrays exactly, so
        // findUniquePosition does not have to scan them:
        "occupiedPositions": new Set(),
        // Backup of the recent publications, because loading them again is slow:
        "publicationsArrayBackup": [],
        // Indicates the status of the time filter:
        "isHistoryActive": false,
        // Indicates if all parts are loaded:
        "isFullyLoaded": false,
        // Number of marker chunk runs that are still busy. The last one to
        // finish hides the loading indicator, see finishMarkerRun:
        "activeMarkerRuns": 0,
        // False once the last caller knows no further publications will arrive:
        "isMoreDataExpected": false,
        // Wait cursor when loading data:
        "loadingIndicator": document.createElement("img"),
        // The info window shown when clicking on a marker:
        "infoWindow": null,
        // Start date of the query and indication if history must be retrieved:
        "requestPeriod": {},
        // License id of the publication whose info-window is currently open
        // (used to deep-link via ?pub=<licenseId> and to avoid re-opening it):
        "openedPublicationLicenseId": null,
        // The element in the popup for the publication date and the bezwaartermijn (see getDetailElement):
        "publicationDetailElm": null,
        // True for a brief window after a user gesture (wheel / pointer / key).
        // The zoom-driven period auto-shrink only fires when this is true, so
        // programmatic zoom changes (initial map load, panTo for permalink,
        // history.replaceState navigation) do NOT clobber ?period=.
        "isUserZooming": false,
        // Timeout id for clearing isUserZooming.
        "userZoomingTimeout": null,
        // The search field:
        "search": {
            // Publications in the list, and the index of the one highlighted with the arrow keys:
            "publications": [],
            "activeIndex": -1,
            // Matches in the archive: publications, total and the number of the next record. Null while they are not known:
            "archive": null,
            "isFailed": false,
            // The words that are searched for:
            "key": "",
            // Earlier responses for the active location, by those words:
            "cache": new Map(),
            // The planned and the running request:
            "timeoutId": null,
            "abortController": null,
            "lastRequestTime": 0,
            // Temporary marker of a publication outside the selected period:
            "markerObject": null
        }
    };

    const cdnHost = "https://basgroot.github.io/bekendmakingen"; // GitHub Pages. Not jsDelivr: that refuses repositories above 50 MB.
    // The history before this year is in a repository per year, such as bekendmakingen.2025. The later years are in history/ of this one:
    const FIRST_YEAR_IN_THIS_REPOSITORY = 2026;
    const MAX_RETRIES = 7; // Max number of retries for fetching publications, to work around temporary network or server issues.
    const MARKER_CHUNK_SIZE = 200; // Publications per chunk. After each chunk the thread is handed back, so the map can draw.
    const MARKER_SPACING_METERS = 25; // One marker per this many meters of outline. Lower means more markers on the same area.
    const MAX_MARKERS_PER_PUBLICATION = 100; // Upper bound on top of the spacing, for a trench of several kilometers.
    // The coats of arms on the markers show from this zoom level. Further out they cover each other, and there are hundreds in view:
    const COAT_OF_ARMS_MIN_ZOOM = 10;
    // Also load the coats of arms this far outside the view (part of its size), for the markers that stick out at the edge:
    const COAT_OF_ARMS_VIEW_MARGIN = 0.1;
    // Creating a marker takes a phone a few milliseconds, and there are hundreds. So only those in view or this far outside it are
    // created, in chunks that are short enough to keep the map responsive:
    const MUNICIPALITY_MARKER_CHUNK_SIZE = 15;
    const MUNICIPALITY_MARKER_VIEW_MARGIN = 0.5;
    const FAVICON_SIZE = 64; // Pixels
    const MARKER_MERGE_SIZE_METERS = 50; // An area whose diagonal is shorter than this gets one marker in its middle: a marker icon is 35 pixels wide, which covers about 50 meters at the default zoom level of 16, so separate markers would only stack.

    // Locations further than this outside the municipality are mistakes, such as a tree of Weert at 73 kilometers. Closer by they can be right:
    // Rotterdam also publishes about roadworks in Rijswijk.
    const MAX_METERS_OUTSIDE_MUNICIPALITY = 10000;

    const SEARCH_MIN_LENGTH = 3; // Characters
    const SEARCH_INTERVAL = 800; // Milliseconds between two search requests
    const SEARCH_PAGE_SIZE = 10; // Publications per request, see loadMoreSearchResults
    const SEARCH_MIN_ZOOM = 14; // Zoom in to at least this level when opening a search result
    const SEARCH_MAX_COMPLETIONS = 4; // Per word
    // Common words in the titles of 2024 to 2026, the most common first, see getSearchCompletions. The same list and rules
    // are in public/zoek.js of the bouwmelding.nl repository.
    const SEARCH_TERMS = (
        "omgevingsvergunning aanvraag besluit vergunning kennisgeving melding woning bouwen evenementenvergunning kappen verkeersbesluit " +
        "dakkapel beschikking ontheffing uitschrijving gehandicaptenparkeerplaats grond verordening boom bomen evenement " +
        "exploitatievergunning dakopbouw woningen vakantieverhuur ingetrokken omgevingsplan sloopmelding asbest schuur container uitrit " +
        "aanbouw bijgebouw verkoop appartementen kozijnen kabels markt alcoholwet kavel bodem slopen alcoholwetvergunning uitweg " +
        "overkapping leidingen zonnepanelen subsidieregeling parkeerplaats aanwijzingsbesluit garage bestemmingsplan rectificatie " +
        "ontwerpbesluit duiker inrit standplaatsvergunning verduurzamen nieuwbouw uitbouw brandveilig bedrijfspand steiger watervergunning " +
        "berging gebouw geweigerd carport verhuur verkeersmaatregel houtopstand standplaats terras koningsdag loods water grondwater " +
        "bodemenergiesysteem festival dakterras brug splitsingsvergunning horeca woonunit kermis kantoor reclame terrasvergunning " +
        "gevelreclame monument geluid beschoeiing alcoholvergunning draagmuur verhuurvergunning omgevingsverordening beleidsregel winkel " +
        "erker mandaatbesluit airco nokverhoging hijskraan legalisatie warmtepomp omzettingsvergunning bedrijfshal rijksmonument balkon " +
        "restaurant oprit mantelzorgwoning kamerverhuur tuinhuis apv-vergunning maatwerkvoorschrift onttrekkingsvergunning schutting " +
        "verlengingsbesluit parkeerverbod erfafscheiding cameratoezicht carnaval laadpaal fietspad sinterklaas intocht huisnummerbesluit " +
        "wijzigingsbesluit veranda sportpark zwembad bestuursdwang kerk isolatie boerderij vuurwerk maatwerkbesluit muziek kerstmarkt " +
        "geluidsontheffing ligplaatsvergunning evenementenmelding hotel aanwezigheidsvergunning serre school kinderopvang " +
        "woonvormingsvergunning objectvergunning avondvierdaagse milieumelding collectevergunning collecte rommelmarkt snippergroen " +
        "bouwmelding stookontheffing kunstwerk woningsplitsing optocht horecavergunning woonboot loterij glasvezel ligplaats braderie " +
        "wijzigingsplan kapvergunning circus huisvestingsvergunning intrekkingsbesluit tiny instemmingsbesluit natuurvergunning " +
        "loterijvergunning carbid begraafplaats molen camping speeltuin huisvestingsverordening legesverordening alcoholontheffing " +
        "mandaatregeling gebruiksmelding milieuvergunning voorbereidingsbesluit windmolen delegatiebesluit weigeringsbesluit " +
        "revisievergunning windturbine gereedmelding kampeerontheffing projectbesluit peilbesluit beheerplan parkeervergunning " +
        "speeltoestel padel parkeerontheffing kapmelding bus-melding vleermuizen bouwvergunning woningvormingsvergunning camper " +
        "schaatsbaan gedoogverklaring kamerverhuurvergunning beheerregeling standbeeld drone crossen"
    ).split(" ");
    const SEARCH_KINDS = ["vergunning", "besluit", "ontheffing", "melding"];

    const ORGANISATION_CLAUSES = {
        "gemeente": 'w.organisatietype any "gemeente deelgemeente"',
        "provincie": "w.organisatietype==provincie",
        "waterschap": "w.organisatietype==waterschap"
    };
    // Joint bodies of governments, such as Vervoerregio Amsterdam. They are not in locations.json: their
    // publications are part of those of the province in which they are located.
    const JOINT_BODY_TYPE = "regionaal samenwerkingsorgaan";
    // National bodies that often publish with a location, and how to refer to them. Handled as joint bodies as well.
    // Selected by name, because their types also have many bodies without anything for a map. The import does
    // request all of those (OTHER_BODIES in scripts/fetch_history.py), so the rare ones come from the history files.
    const NATIONAL_BODIES = {
        "Rijkswaterstaat": "Rijkswaterstaat",
        "Inspectie Leefomgeving en Transport": "de Inspectie Leefomgeving en Transport",
        "Ministerie van Infrastructuur en Waterstaat": "het Ministerie van Infrastructuur en Waterstaat",
        "Ministerie van Onderwijs, Cultuur en Wetenschap": "het Ministerie van Onderwijs, Cultuur en Wetenschap",
        "Autoriteit Nucleaire Veiligheid en Stralingsbescherming": "de Autoriteit Nucleaire Veiligheid en Stralingsbescherming"
    };
    let originToMunicipalityCache = null;

    /**
     * Get the type of a location.
     * @param {string} municipalityName Key in locations.json.
     * @returns {string} "gemeente", "provincie" or "waterschap".
     */
    function getLocationType(municipalityName) {
        return appState.municipalities[municipalityName].type || "gemeente";
    }

    /**
     * Get the zoom level to open a location with.
     * @param {string} municipalityName Key in locations.json.
     * @returns {number} Zoom level.
     */
    function getInitialZoomLevel(municipalityName) {
        return getLocationType(municipalityName) === "gemeente" ? appState.initialZoomLevel : appState.initialZoomLevelRegion;
    }

    /**
     * How much further the map of this location is zoomed out than that of a municipality.
     * Distances between markers are multiplied by this, to look the same on the screen.
     * @param {string} municipalityName Key in locations.json.
     * @returns {number} 1 for a municipality.
     */
    function getMapScale(municipalityName) {
        return 2 ** (appState.initialZoomLevel - getInitialZoomLevel(municipalityName));
    }

    /**
     * Get the text on the marker. A province has its type on a line of its own above the name, because
     * municipalities and water boards can have the same name. The type of a water board is left out:
     * "Hoogheemraadschap van Delfland" → "Delfland".
     * @param {string} municipalityName Key in locations.json.
     * @returns {string} Label.
     */
    function getMarkerLabel(municipalityName) {
        if (getLocationType(municipalityName) === "gemeente") {
            return municipalityName;
        }
        if (getLocationType(municipalityName) === "provincie") {
            return municipalityName.replace(" ", "\n");
        }
        return municipalityName.replace(/^(Waterschap|Hoogheemraadschap|Wetterskip) (van )?/, "");
    }

    /**
     * Reverse lookup of the origin lists: former municipality name → municipality it merged into.
     * Origins that are themselves a current municipality are left out (Amsterdam stays Amsterdam).
     * A former municipality that was split over several municipalities maps to the last one in the list.
     * Built once, after locations.json is loaded.
     * @returns {!{[key: string]: string}} Former municipality name → current municipality key.
     */
    function getOriginToMunicipality() {
        if (originToMunicipalityCache === null) {
            originToMunicipalityCache = {};
            Object.keys(appState.municipalities).forEach(function (municipalityName) {
                const data = appState.municipalities[municipalityName];
                if (data.origin && Array.isArray(data.origin.municipalities)) {
                    data.origin.municipalities.forEach(function (originName) {
                        if (appState.municipalities[originName] === undefined) {
                            originToMunicipalityCache[originName] = municipalityName;
                        }
                    });
                }
            });
        }
        return originToMunicipalityCache;
    }

    /**
     * Find the municipality by name, case insensitive. This must match: ?in=beverwijk
     * A former municipality resolves to the municipality it merged into: ?in=Weesp → Amsterdam.
     * Another name from the "creators" list works as well: ?in='s-Gravenhage → Den Haag.
     * The province may be left out: ?in=Bergen → Bergen (Noord-Holland).
     * A municipality goes before a province of the same name: ?in=Utrecht → Utrecht, ?in=Limburg → Provincie Limburg.
     * @param {string} municipalityName Municipality name from the URL query parameter.
     * @returns {string|boolean} Municipality key or false if not found.
     */
    function getMunicipalityFromUrl(municipalityName) {
        if (!municipalityName) {
            return false;
        }
        const municipalityToFind = municipalityName.toLowerCase();
        let foundMunicipality = false;
        Object.keys(appState.municipalities).forEach(function (municipalityKey) {
            if (municipalityKey.toLowerCase() === municipalityToFind) {
                foundMunicipality = municipalityKey;
            }
        });
        if (foundMunicipality === false) {
            const originToMunicipality = getOriginToMunicipality();
            Object.keys(originToMunicipality).forEach(function (originName) {
                if (originName.toLowerCase() === municipalityToFind) {
                    foundMunicipality = originToMunicipality[originName];
                }
            });
        }
        if (foundMunicipality === false) {
            Object.keys(appState.municipalities).forEach(function (municipalityKey) {
                const creators = appState.municipalities[municipalityKey].creators;
                if (
                    Array.isArray(creators) &&
                    creators.some(function (name) {
                        return name.toLowerCase() === municipalityToFind;
                    })
                ) {
                    foundMunicipality = municipalityKey;
                }
            });
        }
        if (foundMunicipality === false) {
            // Without the province there are two: "Bergen" opens the last one, Bergen (Noord-Holland), which is the largest.
            Object.keys(appState.municipalities).forEach(function (municipalityKey) {
                if (municipalityKey.replace(/ \(.*\)$/, "").toLowerCase() === municipalityToFind) {
                    foundMunicipality = municipalityKey;
                }
            });
        }
        return foundMunicipality;
    }

    /**
     * Customize the map based on query parameters.
     * Examples:
     *   ?in=Hoorn&zoom=15.67&center=52.66031%2C5.06090
     *   ?in=Oostzaan
     * @returns {!object} Map settings.
     */
    function getInitialMapSettings() {
        let zoomLevel = getInitialZoomLevel(appState.activeMunicipality);
        let center = Object.assign({}, appState.municipalities[appState.activeMunicipality].center); // Create new copy
        let lat;
        let lng;
        if (globalThis.URLSearchParams) {
            const urlSearchParams = new globalThis.URLSearchParams(globalThis.location.search);
            let zoomParam = urlSearchParams.get("zoom");
            let centerParam = urlSearchParams.get("center");
            const municipalityParam = getMunicipalityFromUrl(urlSearchParams.get("in"));
            if (municipalityParam) {
                appState.activeMunicipality = municipalityParam;
                console.log("Adjusted municipality from URL: " + municipalityParam);
            }
            center = Object.assign({}, appState.municipalities[appState.activeMunicipality].center);
            zoomLevel = getInitialZoomLevel(appState.activeMunicipality);
            if (zoomParam && centerParam) {
                zoomParam = parseFloat(zoomParam);
                // Zoomed out further than this, there are too many markers in view
                if (zoomParam > zoomLevel - 2 && zoomParam < 20) {
                    zoomLevel = zoomParam;
                    console.log("Adjusted zoom level from URL: " + zoomParam);
                }
                centerParam = centerParam.split(",");
                lat = parseFloat(centerParam[0]);
                lng = parseFloat(centerParam[1]);
                if (Number.isFinite(lat) && Number.isFinite(lng)) {
                    center.lat = lat;
                    center.lng = lng;
                    console.log("Adjusted center from URL");
                }
            }
            updateUrlForLocation(zoomLevel, new google.maps.LatLng(center.lat, center.lng));
        }
        return {
            "zoomLevel": zoomLevel,
            "center": center
        };
    }

    /**
     * Parse an absolute or relative HTTP(S) URL; reject invalid or unsafe schemes.
     * @param {*} url The URL to validate.
     * @returns {?URL} Parsed URL, or null when it is not an HTTP(S) URL.
     */
    function parseHttpUrl(url) {
        if (typeof url !== "string" || !url.trim()) {
            return null;
        }
        try {
            const parsedUrl = new URL(url, globalThis.location.href);
            return parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:" ? parsedUrl : null;
        } catch (_ignore) {
            return null;
        }
    }

    /**
     * Append UTM campaign parameters to a URL so links shared via the
     * "Kopieer link" button are attributable to bouwmelding.nl, matching
     * the parameters used on the "Officiële bekendmaking" link.
     * @param {string} url The URL to append UTM parameters to.
     * @returns {string} The URL with UTM parameters added.
     */
    function addUtmParameters(url) {
        const parsedUrl = parseHttpUrl(url);
        if (parsedUrl === null) {
            return url;
        }
        parsedUrl.searchParams.set("utm_source", "bouwmelding.nl");
        parsedUrl.searchParams.set("utm_medium", "referral");
        parsedUrl.searchParams.set("utm_campaign", "bekendmakingen");
        return parsedUrl.href;
    }

    /**
     * Get the URL that opens a publication. For a search result outside the selected period, that is the month it was
     * published in: otherwise the link would open a map without it.
     * @param {string} licenseId License id of the publication that is shown.
     * @returns {string} URL.
     */
    function getUrlToShare(licenseId) {
        const { markerObject } = appState.search;
        const month = markerObject?.month;
        if (!month || getLicenseIdFromUrl(markerObject.url) !== licenseId || !appState.periodsByKey.has(month)) {
            return globalThis.location.href;
        }
        const url = new URL(globalThis.location.href);
        url.searchParams.set("period", month);
        return url.href;
    }

    /**
     * Display the popup window.
     * https://developers.google.com/maps/documentation/javascript/reference/info-window#InfoWindow.open
     * @param {!object} marker Marker showing the popup.
     * @param {string} iconName Icon file name.
     * @param {string} title Title (plain text).
     * @param {string} description Description (plain text).
     * @param {string} urlDoc Link to the official publication.
     * @param {?string} licenseId License id, or null when there is no detail
     * @returns {void}
     */
    function showInfoWindow(marker, iconName, title, description, urlDoc, licenseId) {
        const container = document.createElement("div");

        const img = document.createElement("img");
        img.src = cdnHost + "/img/" + iconName + ".svg";
        img.className = "info_window_image";
        img.alt = "";
        container.appendChild(img);

        const heading = document.createElement("h2");
        heading.className = "info_window_heading";
        heading.textContent = title;
        container.appendChild(heading);

        const body = document.createElement("div");
        body.className = "info_window_body";

        // Placeholder element that parseBekendmaking() locates via getDetailElement
        // and fills with the bezwaartermijn details. Setting .id as a property
        // is safe regardless of what characters licenseId contains.
        if (licenseId !== null) {
            const placeholder = document.createElement("div");
            placeholder.id = licenseId;
            // Reserve some vertical space (matches previous layout).
            placeholder.appendChild(document.createElement("br"));
            placeholder.appendChild(document.createElement("br"));
            placeholder.appendChild(document.createElement("br"));
            body.appendChild(placeholder);
            appState.publicationDetailElm = placeholder;
        }

        const descriptionPara = document.createElement("p");
        descriptionPara.className = "info_window_description";
        descriptionPara.textContent = description;
        body.appendChild(descriptionPara);

        // Only render links with a validated HTTP(S) URL.
        const parsedUrl = parseHttpUrl(urlDoc);
        if (parsedUrl !== null) {
            const linkPara = document.createElement("p");
            const link = document.createElement("a");
            link.title = parsedUrl.href;
            if (parsedUrl.hostname === "officielebekendmakingen.nl" || parsedUrl.hostname.endsWith(".officielebekendmakingen.nl")) {
                parsedUrl.searchParams.set("utm_source", "bouwmelding.nl");
                parsedUrl.searchParams.set("utm_medium", "referral");
                parsedUrl.searchParams.set("utm_campaign", "bekendmakingen");
            }
            link.href = parsedUrl.href;
            // Original code had target="blank" (a named window called "blank")
            // instead of "_blank" (new tab). Use the correct value plus rel
            // attributes that prevent the opened page from accessing this one.
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.textContent = "Officiële bekendmaking";
            linkPara.appendChild(link);
            body.appendChild(linkPara);
        }

        // "Kopieer link" button: copies the current URL (including ?pub= and
        // UTM parameters) to the clipboard so the deep link to this info-window
        // can be shared.
        if (licenseId) {
            const copyPara = document.createElement("p");
            const copyButton = document.createElement("button");
            copyButton.type = "button";
            copyButton.className = "info_window_copy_link";
            copyButton.textContent = "Kopieer link";
            copyButton.setAttribute("aria-live", "polite");
            copyButton.addEventListener("click", function () {
                // Make sure the URL reflects the currently shown publication
                // before copying (in case the user clicked very quickly).
                updateUrlForPublication(licenseId);
                const url = addUtmParameters(getUrlToShare(licenseId));
                const showCopied = function () {
                    const original = copyButton.textContent;
                    copyButton.textContent = "Gekopieerd";
                    globalThis.setTimeout(function () {
                        copyButton.textContent = original;
                    }, 1500);
                };
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(url).then(showCopied, function (err) {
                        console.error("Clipboard write failed", err);
                        globalThis.prompt("Kopieer deze link:", url);
                    });
                } else {
                    globalThis.prompt("Kopieer deze link:", url);
                }
            });
            copyPara.appendChild(copyButton);
            body.appendChild(copyPara);
        }

        container.appendChild(body);
        appState.infoWindow.setContent(container);
        // Reflect the currently open publication in the URL, so it can be shared.
        appState.openedPublicationLicenseId = licenseId || null;
        updateUrlForPublication(licenseId || null);
        const map =
            appState.map.getStreetView().getVisible() ?
                (console.log("Streetview is visible. Showing infoWindow there."), appState.map.getStreetView())
            :   appState.map;
        appState.infoWindow.open({
            "anchor": marker,
            "map": map,
            "shouldFocus": true
        });
        appState.infoWindow.setMap(map); // Workaround for issue with infoWindow not showing in Street View: https://issuetracker.google.com/issues/35828818?pli=1
    }

    /**
     * Parse the response of the license document to find the date the license is granted.
     * @param {string} responseXml XML.
     * @returns {!Array<?>|!NodeList<!Element>} Alineas.
     */
    function getAlineas(responseXml) {
        /**
         * Replaces tags in the given value.
         * @param {string} value The value to replace tags in.
         * @returns {string} The value with tags replaced.
         */
        function replaceTags(value) {
            const tags = [
                [
                    '<extref doc="https://www.alkmaar.nl/bestuur-en-organisatie/het-ergens-niet-mee-eens-zijn/bezwaar-en-beroep">website</extref>',
                    "website"
                ], // Alkmaar https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-77888/1/xml/gmb-2023-77888.xml
                ['<extref doc="https://www.alkmaar.nl/direct-regelen/wonen-verhuizen-en-verbouwen/bezwaar-en-beroep">website</extref>', "website"], // Alkmaar https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-23049/1/xml/gmb-2023-23049.xml
                ["<!--Element br verwijderd -->", ""], // Zaanstad https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-77748/1/xml/gmb-2023-77748.xml
                ['<nadruk type="vet">', ""], // Hoorn https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-74922/1/xml/gmb-2023-74922.xml
                ['<nadruk type="cur">', ""], // Hoorn https://repository.overheid.nl/frbr/officielepublicaties/gmb/2022/gmb-2022-577976/1/xml/gmb-2022-577976.xml
                ['<nadruk type="ondlijn">', ""], // Hoorn https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-32648/1/xml/gmb-2023-32648.xml
                ["<nadruk>", ""], // Almere https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-546947/1/xml/gmb-2026-546947.xml
                ["</nadruk>", ""], // Hoorn
                [" :", ":"] // Den Helder https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-81009/1/xml/gmb-2023-81009.xml
            ];
            let result = value;
            // Remove all double spaces in all forms: Landsmeer https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-74508/1/xml/gmb-2023-74508.xml
            result = result.replace(/\s\s+/g, " ");
            tags.forEach(function (tag) {
                result = result.replaceAll(tag[0], tag[1]);
            });
            return result;
        }

        const parser = new globalThis.DOMParser();
        let xmlDoc;
        try {
            xmlDoc = parser.parseFromString(replaceTags(responseXml).toLowerCase(), "text/xml");
        } catch (e) {
            console.error("Error parsing " + responseXml);
            console.error(e);
            return [];
        }
        // Two document XML schemas exist. Note: the XML was lowercased above, so the
        // STOP elements <Al>/<Kop> are matched here as "al"/"kop".
        //
        // Old schema (officiele-publicatie, op-xsd-2012-3): the body text lives in
        // <tekst> blocks, inside zakelijke-mededeling-tekst (besluiten/vergunningen)
        // or regeling-tekst (verkeersbesluiten/regelingen).
        // gemeenteblad / zakelijke-mededeling / zakelijke-mededeling-tekst / tekst / <al>Verzonden naar aanvrager op: 20-09-2022</al>
        const teksten = xmlDoc.getElementsByTagName("tekst");
        if (teksten.length > 0) {
            const alineas = [];
            Array.from(teksten).forEach(function (tekst) {
                // Tussenkop is required for Den Haag https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-78971/1/xml/gmb-2023-78971.xml
                Array.from(tekst.querySelectorAll("al,tussenkop")).forEach(function (node) {
                    alineas.push(node);
                });
            });
            return alineas;
        }
        // New schema (STOP/IMOP, OfficielePublicatie): the body text lives in <Al>
        // paragraphs and <Kop> headings (lowercased to "al"/"kop" above). STOP
        // documents contain no <tekst> element, so this branch only runs for them.
        if (xmlDoc.getElementsByTagName("al").length > 0) {
            return xmlDoc.querySelectorAll("al,kop");
        }
        return [];
    }

    /**
     * Determine the zIndex of a marker, so newer publications are drawn on top
     * of older ones, regardless of when their marker happens to be added
     * (delayed off-screen markers, live data arriving after the history files).
     *
     * The date has no time component, so publications of the same day are
     * ordered by their publication number (gmb-2026-581073 → 581073), which
     * is handed out in sequence. The number is not usable across days: numbers
     * reserved earlier are regularly published days later.
     *
     * Day × 1,000,000 + number does not fit the 32-bit zIndex when counted
     * from 1970, so the days are counted from the first marker of the current
     * view. A view spans a month or a few weeks; 32 bits allow ±5 years.
     * @param {!object} publication Publication to draw.
     * @returns {number} zIndex.
     */
    function getMarkerZIndex(publication) {
        const msPerDay = 24 * 60 * 60 * 1000;
        const licenseId = getLicenseIdFromUrl(publication.urlDoc);
        const number = licenseId === false ? 0 : Number.parseInt(licenseId.split("-").pop(), 10) || 0;
        const time = publication.date.getTime();
        if (!Number.isFinite(time)) {
            // Invalid date: must not become the origin, or every marker of the view gets NaN.
            return 0;
        }
        if (appState.zIndexOriginTime === null) {
            appState.zIndexOriginTime = time;
        }
        const day = Math.round((time - appState.zIndexOriginTime) / msPerDay);
        return day * 1000000 + Math.min(number, 999999);
    }

    /**
     * Calculate the period since the license was granted, to see if it is applicable for formal objection.
     * @param {!Date} date Decision date.
     * @returns {number} Number of days passed.
     */
    function getDaysPassed(date) {
        const today = new Date(new Date().toDateString()); // Rounded date
        const dateFrom = new Date(date.toDateString());
        return Math.round((today.getTime() - dateFrom.getTime()) / (1000 * 60 * 60 * 24));
    }

    /**
     * Construct a local calendar date without the special handling of years 0-99.
     * @param {number} year Calendar year.
     * @param {number} month Month, from 1 to 12.
     * @param {number} day Day of the month.
     * @returns {!Date} Calendar date at local midnight.
     */
    function createCalendarDate(year, month, day) {
        const result = new Date(0);
        result.setFullYear(year, month - 1, day);
        result.setHours(0, 0, 0, 0);
        return result;
    }

    /**
     * Count calendar days between dates without daylight-saving-time rounding.
     * @param {!Date} from First calendar date.
     * @param {!Date} to Second calendar date.
     * @returns {number} Signed number of calendar days from the first to the second date.
     */
    function getCalendarDaysDifference(from, to) {
        const fromUtc = new Date(0);
        const toUtc = new Date(0);
        fromUtc.setUTCFullYear(from.getFullYear(), from.getMonth(), from.getDate());
        toUtc.setUTCFullYear(to.getFullYear(), to.getMonth(), to.getDate());
        return (toUtc.getTime() - fromUtc.getTime()) / (24 * 60 * 60 * 1000);
    }

    /**
     * Get holidays and currently known equivalent days under the Algemene termijnenwet.
     * @param {number} year Calendar year.
     * @returns {!Array<!Date>} Excluded calendar dates in the given year.
     */
    function getLegalHolidays(year) {
        // Gregorian Easter, Meeus/Jones/Butcher algorithm.
        const a = year % 19;
        const b = Math.floor(year / 100);
        const c = year % 100;
        const d = Math.floor(b / 4);
        const e = b % 4;
        const f = Math.floor((b + 8) / 25);
        const g = Math.floor((b - f + 1) / 3);
        const h = (19 * a + b - d - g + 15) % 30;
        const i = Math.floor(c / 4);
        const k = c % 4;
        const l = (32 + 2 * e + 2 * i - h - k) % 7;
        const m = Math.floor((a + 11 * h + 22 * l) / 451);
        const easterMonth = Math.floor((h + l - 7 * m + 114) / 31);
        const easterDay = ((h + l - 7 * m + 114) % 31) + 1;
        // Article 3: https://wetten.overheid.nl/BWBR0002448/#Artikel3
        const royalDay = createCalendarDate(year, 4, year >= 2014 ? 27 : 30);
        if (royalDay.getDay() === 0) {
            royalDay.setDate(royalDay.getDate() - 1);
        }
        const holidays = [
            createCalendarDate(year, 1, 1),
            royalDay,
            createCalendarDate(year, 5, 5), // Liberation Day counts every year.
            createCalendarDate(year, 12, 25),
            createCalendarDate(year, 12, 26)
        ];
        for (const offset of [-2, 1, 39, 50]) {
            // Good Friday, Easter Monday, Ascension Day and Whit Monday.
            holidays.push(createCalendarDate(year, easterMonth, easterDay + offset));
        }
        // Known additional days (brugdagen); future designations require updating this list.
        // https://wetten.overheid.nl/BWBR0051300/#Artikel1
        const equivalentDays = {
            "2027": [[5, 7]],
            "2028": [
                [4, 28],
                [5, 26]
            ]
        };
        for (const [month, day] of equivalentDays[year] || []) {
            holidays.push(createCalendarDate(year, month, day));
        }
        return holidays;
    }

    /**
     * Extend a statutory deadline to the next day allowed by the Algemene termijnenwet.
     * @param {!Date} deadline Unadjusted final day, inclusive.
     * @returns {!Date} Inclusive final day after weekend and holiday correction.
     */
    function extendLegalDeadline(deadline) {
        const result = new Date(deadline.getTime());
        // Article 1: https://wetten.overheid.nl/BWBR0002448/#Artikel1
        while (
            result.getDay() === 0 ||
            result.getDay() === 6 ||
            getLegalHolidays(result.getFullYear()).some(function (holiday) {
                return holiday.getMonth() === result.getMonth() && holiday.getDate() === result.getDate();
            })
        ) {
            result.setDate(result.getDate() + 1);
        }
        return result;
    }

    /**
     * Get the name of a location inside a sentence: "gemeente Hoorn", "provincie Noord-Holland".
     * @param {string} name Key in locations.json.
     * @returns {string} Type and name.
     */
    function getNameWithType(name) {
        return getLocationType(name) === "gemeente" ?
                // Also used inside parentheses: Bergen (Limburg) → gemeente Bergen, Limburg
                "gemeente " + name.replace(/ \((.+)\)$/, ", $1")
            :   name.charAt(0).toLowerCase() + name.slice(1);
    }

    /**
     * Get the government that published, for the popup: "provincie Noord-Holland". This is the location
     * of which the publication was loaded. Its predecessors are part of it: a publication from before
     * the merger gets "nu waterschap Limburg".
     * @param {!object} publication Publication object.
     * @returns {string} Type and name.
     */
    function getIssuer(publication) {
        const name = publication.source;
        const { origin } = appState.municipalities[name];
        const isPredecessor = origin !== undefined && publication.date.getFullYear() < origin.year && !origin.municipalities.includes(name);
        return (isPredecessor ? "nu " : "") + getNameWithType(name);
    }

    /**
     * Get the first line of the popup, with the publication date and the government that published. The
     * description of a publication of a joint body or national body ends with its name, see createPublication.
     * Its source is the province, which did not publish it.
     * @param {!object} publication Publication object.
     * @returns {string} Text, e.g. "Gepubliceerd: maandag 21 december 2026 (provincie Noord-Holland)."
     */
    function getPublishedText(publication) {
        const dateFormatOptions = { "weekday": "long", "year": "numeric", "month": "long", "day": "numeric" };
        const isFromJointBody = /\nDit is een publicatie van .+\.$/.test(publication.description);
        return (
            "Gepubliceerd: " +
            publication.date.toLocaleDateString("nl-NL", dateFormatOptions) +
            (isFromJointBody ? "." : " (" + getIssuer(publication) + ").")
        );
    }

    /**
     * Get the element in the popup for the publication date and the bezwaartermijn. Not with getElementById: Google Maps
     * adds the popup to the page a moment after opening it, so a text that needs no request would come too early.
     * @param {string} licenseId License ID.
     * @returns {?object} Element, or null when the popup shows another publication.
     */
    function getDetailElement(licenseId) {
        return appState.publicationDetailElm?.id === licenseId ? appState.publicationDetailElm : null;
    }

    /**
     * Fill the popup with the publication date and, when known, the bezwaartermijn.
     * @param {string} licenseId License ID.
     * @param {string} text Regular text.
     * @param {string} boldText Text shown in bold on the last line; can be empty.
     * @returns {void}
     */
    function showBezwaartermijn(licenseId, text, boldText) {
        const licenseIdElm = getDetailElement(licenseId);
        if (licenseIdElm !== null) {
            licenseIdElm.textContent = "";
            const textNode = document.createTextNode(text);
            licenseIdElm.appendChild(textNode);
            if (boldText) {
                licenseIdElm.appendChild(document.createElement("br"));
                const bold = document.createElement("b");
                bold.textContent = boldText;
                licenseIdElm.appendChild(bold);
            }
            licenseIdElm.appendChild(document.createElement("br"));
            licenseIdElm.appendChild(document.createElement("br"));
        }
    }

    /**
     * Check if the title and type can belong to a decision that is open to objection (bezwaar).
     * @param {!object} publication Publication object.
     * @returns {boolean} False for applications, draft decisions, participation and appeals (beroep).
     */
    function isObjectionProcedure(publication) {
        const title = publication.title.toLowerCase();
        // An objection is not possible yet, not possible at all, or it is an appeal (beroep).
        const isOtherProcedure =
            ["participatie", "ruimtelijk plan of omgevingsdocument"].includes(publication.type) ||
            /ontwerp|concept|voorgenomen|zienswijze|inspraak|aangevraagd|ingediend|ontvangen|ontvangst|melding|beslistermijn|behandeltermijn|op bezwaar|uitgebreide/.test(
                title
            ) ||
            /intrek\w+ (van )?(de |een )?(aanvraag|verzoek)/.test(title);
        // "Besluit op aanvraag" is a decision, "Aanvraag omgevingsvergunning" is not.
        const isApplication =
            /aanvra(ag|gen)/.test(title) && !/besluit|beschikking|verleen|verlening|geweigerd|weigering|toegekend|vergund|toestemming/.test(title);
        return !isOtherProcedure && !isApplication;
    }

    /**
     * Get the last day to object from the metadata of the publication (datumEindeReactietermijn).
     * The government also fills that field for applications and draft decisions. Their period is not
     * for objections (bezwaar), so those are left to the text of the publication.
     * @param {!object} publication Publication object.
     * @returns {?Date} Last day to object, or null when the metadata does not have it.
     */
    function getObjectionDeadline(publication) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(publication.responseDeadline ?? "");
        if (match === null) {
            return null;
        }
        if (!isObjectionProcedure(publication)) {
            return null;
        }
        const deadline = createCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
        // The period is six weeks and starts around the publication date. Some governments enter the publication
        // date itself, or a wrong year: showing those would tell visitors too early, or too late, that it is over.
        const daysAfterPublication = getCalendarDaysDifference(publication.date, deadline);
        // Date normalizes overflow (31 February).
        if (deadline.getMonth() + 1 !== Number(match[2]) || daysAfterPublication < 7 || daysAfterPublication > 92) {
            return null;
        }
        return deadline;
    }

    /**
     * Show the last day to object that the government supplied with the publication.
     * @param {string} licenseId License ID.
     * @param {!object} publication Publication object.
     * @param {!Date} deadline Last day to object.
     * @returns {void}
     */
    function showObjectionDeadline(licenseId, publication, deadline) {
        const dateFormatOptions = { "weekday": "long", "year": "numeric", "month": "long", "day": "numeric" };
        const remainingDays = getCalendarDaysDifference(new Date(), deadline) + 1;
        showBezwaartermijn(
            licenseId,
            getPublishedText(publication) + "\nEinddatum voor bezwaar (tot en met): " + deadline.toLocaleDateString("nl-NL", dateFormatOptions) + ".",
            remainingDays > 0 ? "Resterend aantal dagen voor bezwaar: " + remainingDays + "." : "Geen bezwaar meer mogelijk."
        );
    }

    /**
     * Parse the response of the license document to find the date the license is granted.
     * @param {string} responseXml XML response.
     * @param {!object} publication Publication object.
     * @param {string} licenseId License ID.
     * @returns {void}
     */
    function parseBekendmaking(responseXml, publication, licenseId) {
        const normalizedTitle = publication.title.toLowerCase();

        /**
         * Converts month names to their corresponding numeric values.
         * @param {string} value The month name to convert.
         * @returns {string} The numeric value of the month.
         */
        function convertMonthNames(value) {
            return value
                .replace("januari", "01")
                .replace("februari", "02")
                .replace("maart", "03")
                .replace("april", "04")
                .replace("mei", "05")
                .replace("juni", "06")
                .replace("juli", "07")
                .replace("augustus", "08")
                .replace("september", "09")
                .replace("oktober", "10")
                .replace("november", "11")
                .replace("december", "12");
        }

        /**
         * Parses a calendar date at the start of the value, rejecting impossible dates.
         * @param {string} value The date value to parse.
         * @returns {!object} Object with parsed date, if valid.
         */
        function parseDate(value) {
            // Arnhem uses YYYY-MM-DD: https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-519317/1/xml/gmb-2026-519317.xml
            value = value.replace(/^(\d{4})-(\d{2})-(\d{2})(?!\d)/, "$3-$2-$1");
            // Accept DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY or DD MM YYYY.
            // A date may be followed by publication text or a time, but not more digits. The space
            // after the date is sometimes missing ("14 januari 2027laten weten").
            const match = /^(\d{2})([ ./-])(\d{2})\2(\d{4})(?!\d)/.exec(value);
            if (match !== null) {
                const day = Number(match[1]);
                const month = Number(match[3]);
                const year = Number(match[4]);
                const parsedDate = createCalendarDate(year, month, day);
                // Date normalizes overflow (e.g. 31 February); reject it by round-tripping.
                if (
                    year > 0 &&
                    Number.isFinite(parsedDate.getTime()) &&
                    parsedDate.getFullYear() === year &&
                    parsedDate.getMonth() === month - 1 &&
                    parsedDate.getDate() === day
                ) {
                    return {
                        "date": parsedDate,
                        "isValid": true
                    };
                }
            }
            console.error("Error parsing date (" + value + ") of license " + publication.urlApi);
            return {
                "isValid": false
            };
        }

        /**
         * Retrieves the date from the given text value.
         * @param {string} value The text value to extract the date from.
         * @param {boolean} isNextValueBekendmakingsDate Whether the previous
         *     text node was the "datum bekendmaking besluit:" marker, meaning
         *     the current value should be interpreted as that date (Den Haag).
         * @param {boolean} isStop Whether the document uses the STOP/IMOP schema
         *     (OfficielePublicatie). STOP documents use different wording, so a
         *     dedicated terinzage rule is applied and the permit identifiers are
         *     skipped to avoid false positives on the regulatory body text.
         * @returns {!object} Object with parsed date (when isValid is true) and
         *     the updated isNextValueBekendmakingsDate flag for the next call.
         */
        function getDateFromText(value, isNextValueBekendmakingsDate, isStop) {
            const identifier = "@@@";
            const identifiersStart = [
                "verzonden naar aanvrager op: ",
                "de gemeente heeft op ",
                "de gemeente opmeer heeft op ", // Opmeer https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-79622/1/xml/gmb-2023-79622.xml
                "besluit verzonden: ", // Zaandam https://repository.overheid.nl/frbr/officielepublicaties/gmb/2022/gmb-2022-580371/1/xml/gmb-2022-580371.xml
                "besluit verzonden op: ", // Amsterdam https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-585877/1/xml/gmb-2026-585877.xml
                "besluitdatum: ", // Landsmeer https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-74508/1/xml/gmb-2023-74508.xml
                "gemeente amstelveen heeft op ", // Amstelveen https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-95322/1/xml/gmb-2023-95322.xml
                "verzonden op: ", // Dijk en Waard https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-85385/1/xml/gmb-2023-85385.xml
                "(verzonden ", // Waterland https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-67428/1/xml/gmb-2023-67428.xml
                "verzonden ", // Hoorn https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-86314/1/xml/gmb-2023-86314.xml
                "verleende omgevingsvergunning is verzonden op ", // Hoorn https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-84721/1/xml/gmb-2023-84721.xml
                "verleende omgevingsvergunning is verzonden ", // Hoorn https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-29091/1/xml/gmb-2023-29091.xml
                "verzenddatum besluit: ", // Koggenland https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-68991/1/xml/gmb-2023-68991.xml
                "verzenddatum: ", // Den Helder https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-2603/1/xml/gmb-2023-2603.xml
                "verzendatum: ", // Den Helder https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-59281/1/xml/gmb-2023-59281.xml
                "bekendmakingsdatum: ", // Heemskerk https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-67866/1/xml/gmb-2023-67866.xml
                "datum besluit: ", // Edam-Volendam https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-74723/1/xml/gmb-2023-74723.xml
                "datum verzending besluit: ", // Almere https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-31954/1/xml/gmb-2023-31954.xml
                "datum verzending: ", // Eindhoven https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-518340/1/xml/gmb-2026-518340.xml
                "datum bekendmaking besluit: ", // Den Haag https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-510313/1/xml/gmb-2026-510313.xml
                "definitieve beschikking verzonden: ", // Nijmegen https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-566417/1/xml/gmb-2026-566417.xml
                "de omgevingsvergunning is op ", // Breda https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-521655/1/xml/gmb-2026-521655.xml
                "verleend: ", // Breda https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-547477/1/xml/gmb-2026-547477.xml
                "datum besluit verzonden/bekendmaking: ", // Amersfoort https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-533483/1/xml/gmb-2026-533483.xml
                "datum besluit verzonden/bekendmaking:", // Amersfoort https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-554604/1/xml/gmb-2026-554604.xml
                "het besluit is op ", // Leeuwarden https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-509850/1/xml/gmb-2026-509850.xml
                "datum besluit verzonden: ", // Roosendaal https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-508823/1/xml/gmb-2026-508823.xml
                "besluitdatum ", // Ede https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-534135/1/xml/gmb-2026-534135.xml
                "bekendgemaakt/verzonden op op ", // Venlo https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-558078/1/xml/gmb-2026-558078.xml
                "bekendgemaakt/verzonden op ", // Venlo https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-509441/1/xml/gmb-2026-509441.xml
                "bekendgemaakt op ", // Venlo https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-574887/1/xml/gmb-2026-574887.xml
                "- verzenddatum: ", // Haarlemmermeer https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-511345/1/xml/gmb-2026-511345.xml
                "- verzenddatum:", // Haarlemmermeer https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-523962/1/xml/gmb-2026-523962.xml
                "de burgemeester van den helder maakt bekend, dat hij op " // Den Helder https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-20399/1/xml/gmb-2023-20399.xml
            ];
            const identifiersStartWithObjectionStart = [
                "de termijn voor het indienen van een bezwaar start op " // Gouda https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-37420/1/xml/gmb-2023-37420.xml
            ];
            const identifiersWithDeadline = [
                "als u het niet eens bent met dit besluit dan kunt u binnen zes weken na de verzenddatum bezwaar maken. op onze website kunt u lezen hoe u online of per post uw bezwaar kunt indienen. uw bezwaarschrift moet vóór ", // Alkmaar
                "u kunt het college van de gemeente heemstede tot en met ", // Heemstede https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-77700/1/xml/gmb-2023-77700.xml
                "tegen dit besluit kunt u bezwaar maken. het bezwaarschrift moet uiterlijk ", // Utrecht https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-590204/1/xml/gmb-2026-590204.xml
                "als u belanghebbende bent en u het niet eens bent met het besluit, dan kunt u dat tot en met ", // Tilburg https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-568879/1/xml/gmb-2026-568879.xml
                "u kunt de gemeente tilburg tot ", // Tilburg https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-510915/1/xml/gmb-2026-510915.xml
                "u kunt de gemeente leeuwarden tot ", // Leeuwarden https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-568964/1/xml/gmb-2026-568964.xml
                "u kunt burgemeester en wethouders tot ", // Dordrecht https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-515241/1/xml/gmb-2026-515241.xml
                "u kunt de gemeente tot en met ", // Tilburg https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-546337/1/xml/gmb-2026-546337.xml
                "u kunt de gemeente tot " // Dijk en Waard https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-76678/1/xml/gmb-2023-76678.xml
            ];
            const identifiersMiddle = [
                " het besluit is verzonden op ", // Bloemendaal https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-94061/1/xml/gmb-2023-94061.xml
                " (verzonden ", // Texel
                ", verzonden ", // Haarlem https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-31494/1/xml/gmb-2023-31494.xml
                ", verzenddatum ", // Bergen NH https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-76348/1/xml/gmb-2023-76348.xml
                " (verzenddatum ", // Groningen https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-79536/1/xml/gmb-2023-79536.xml
                ", verleend op ", // Beverwijk https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-81123/1/xml/gmb-2023-81123.xml
                " (datum besluit ", // Rotterdam https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-92486/1/xml/gmb-2023-92486.xml
                " het besluit is op ", // Amersfoort https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-510371/1/xml/gmb-2026-510371.xml
                " de verzenddatum van de omgevingsvergunning is ", // Leeuwarden https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-519289/1/xml/gmb-2026-519289.xml
                " de verzenddatum is ", // Leeuwarden https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-553331/1/xml/gmb-2026-553331.xml
                ", verzenddatum: ", // Leeuwarden https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-549520/1/xml/gmb-2026-549520.xml
                " naar de aanvrager verzonden: ", // Delft https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-514033/1/xml/gmb-2026-514033.xml
                "de termijn voor het indienen van een bezwaarschrift start op " // Aalsmeer https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-63996/1/xml/gmb-2023-63996.xml
            ];
            const identifiersAfter = [
                " (op dezelfde dag verzonden)", // Rotterdam https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-513766/1/xml/gmb-2026-513766.xml
                " een besluit genomen op de aanvraag", // Enschede https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-565720/1/xml/gmb-2026-565720.xml
                " een besluit verzonden op de aanvraag", // Zoetermeer https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-510536/1/xml/gmb-2026-510536.xml
                " een besluit (buitenplanse omgevingsplanactiviteit) verzonden op de aanvraag", // Zoetermeer https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-558140/1/xml/gmb-2026-558140.xml
                ", is een evenementenvergunning verleend", // Zwolle https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-517138/1/xml/gmb-2026-517138.xml
                " een aanvraag omgevingsvergunning verleend", // Hilversum https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-520233/1/xml/gmb-2026-520233.xml
                " is een omgevingsvergunning verleend" // Noordoostpolder https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-93843/1/xml/gmb-2023-93843.xml
            ];
            const identifierNextValueIsDate = "datum bekendmaking besluit:"; // Den Haag https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-79557/1/xml/gmb-2023-79557.xml
            let i;
            let pos;
            let isDateOfDeadline = false;
            let isExclusiveDeadline = false;
            let isObjectionStartDate = false;
            let result;
            if (value === identifierNextValueIsDate) {
                // Marker text only - the actual date is in the next text node.
                // Skip the rest of the identifier matching since none can match
                // the marker itself.
                return {
                    "isValid": false,
                    "isNextValueBekendmakingsDate": true
                };
            }
            // "Gemeente Amstelveen heeft op <datum> een aanvraag .. ontvangen" starts like a decision, but
            // there is nothing to object to yet: https://repository.overheid.nl/frbr/officielepublicaties/gmb/2026/gmb-2026-510185/1/xml/gmb-2026-510185.xml
            if (/^(de )?gemeente ([^.]+ )?heeft op [^.]* aanvraag [^.]*ontvangen/.test(value)) {
                return {
                    "isValid": false,
                    "isNextValueBekendmakingsDate": false
                };
            }
            value = convertMonthNames(value);
            if (isNextValueBekendmakingsDate === true) {
                value = identifier + value;
            }
            isNextValueBekendmakingsDate = false;
            // STOP/IMOP documents (omgevingsplan-wijzigingen, kennisgevingen) do
            // not use the permit "verzonden" wording, and their long regulatory
            // texts contain many unrelated dates. Only trust the terinzage /
            // bekendmaking sentence, e.g. "... ligt met ingang van <datum> ... ter
            // inzage".
            if (isStop && value.indexOf("ter inzage") !== -1) {
                const terinzageCues = [
                    "ligt met ingang van ",
                    "ligt vanaf ",
                    "ter inzage met ingang van ",
                    "ter inzage vanaf ",
                    "ter inzage gelegd met ingang van ",
                    "ter inzage gelegd vanaf "
                ];
                for (i = 0; i < terinzageCues.length; i += 1) {
                    pos = value.indexOf(terinzageCues[i]);
                    if (pos !== -1) {
                        value = identifier + value.substring(pos + terinzageCues[i].length);
                        break;
                    }
                }
            }
            // If not found, try the regular way of publishing:
            if (!isStop && !value.startsWith(identifier)) {
                for (i = 0; i < identifiersStart.length; i += 1) {
                    if (value.startsWith(identifiersStart[i])) {
                        value = value.replace(identifiersStart[i], identifier);
                        break;
                    }
                }
            }
            // If not found, try the regular way of publishing objection start date:
            if (!isStop && !value.startsWith(identifier)) {
                for (i = 0; i < identifiersStartWithObjectionStart.length; i += 1) {
                    pos = value.indexOf(identifiersStartWithObjectionStart[i]);
                    if (pos !== -1) {
                        value = identifier + value.substring(pos + identifiersStartWithObjectionStart[i].length);
                        isObjectionStartDate = true;
                        break;
                    }
                }
            }
            // If not found, try the Noordoostpolder way of publishing:
            if (!isStop && !value.startsWith(identifier)) {
                for (i = 0; i < identifiersAfter.length; i += 1) {
                    // Noordoostpolder has this in the title: https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-93843/1/xml/gmb-2023-93843.xml
                    pos = value.indexOf(identifiersAfter[i]);
                    if (pos !== -1) {
                        // A one-digit day leaves a leading space: "op 1 maart 2023 is een ..".
                        value = identifier + value.substring(pos - 10, pos).trim();
                        break;
                    }
                }
            }
            // If not found, try the Alkmaar way of publishing:
            if (!isStop && !value.startsWith(identifier)) {
                for (i = 0; i < identifiersWithDeadline.length; i += 1) {
                    if (value.startsWith(identifiersWithDeadline[i])) {
                        value = value.replace(identifiersWithDeadline[i], identifier);
                        isDateOfDeadline = true;
                        isExclusiveDeadline = identifiersWithDeadline[i].includes("vóór ");
                        break;
                    }
                }
            }
            // If not found, try the Texel way of publishing:
            if (!isStop && !value.startsWith(identifier)) {
                // Velsen repeats part of title (Zeeweg 343, interne constructiewijziging (07/02/2022) 143528-2022):
                identifiersMiddle.push(normalizedTitle.substring(normalizedTitle.length - 4) + " ("); // Velsen https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-69953/1/xml/gmb-2023-69953.xml
                for (i = 0; i < identifiersMiddle.length; i += 1) {
                    // Bergen, Castricum etc. have this in the title: https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-76348/1/xml/gmb-2023-76348.xml
                    pos = normalizedTitle.indexOf(identifiersMiddle[i]);
                    if (pos !== -1) {
                        // Haarlem: ...activiteit handelen in strijd met regels ruimtelijke ordening, verzonden 16 januari 2023
                        value = identifier + convertMonthNames(normalizedTitle.substring(pos + identifiersMiddle[i].length));
                        break;
                    }
                    pos = value.indexOf(identifiersMiddle[i]);
                    if (pos !== -1) {
                        value = identifier + value.substring(pos + identifiersMiddle[i].length);
                        break;
                    }
                }
            }
            if (value.startsWith(identifier)) {
                value = value.substring(identifier.length);
                if (value.substring(1, 2) === " " || value.substring(1, 2) === "-") {
                    value = "0" + value;
                }
                // Remove time from dates:
                result = parseDate(value);
                if (result.isValid) {
                    result.isDateOfDeadline = isDateOfDeadline;
                    result.isExclusiveDeadline = isExclusiveDeadline;
                    result.isObjectionStartDate = isObjectionStartDate;
                    result.isNextValueBekendmakingsDate = isNextValueBekendmakingsDate;
                    return result;
                }
            }
            return {
                "isValid": false,
                "isNextValueBekendmakingsDate": isNextValueBekendmakingsDate
            };
        }

        const alineas = getAlineas(responseXml);
        // STOP/IMOP documents use the <OfficielePublicatie> root element.
        const isStop = responseXml.indexOf("<OfficielePublicatie") !== -1;
        const dateFormatOptions = { "weekday": "long", "year": "numeric", "month": "long", "day": "numeric" };
        let datumBekendgemaakt; // Datum verzonden aan belanghebbende(n)
        let resterendAantalDagenBezwaartermijn;
        let i;
        let j;
        let alinea;
        let textToShow = "";
        let textToShowBold = "";
        let isNextValueBekendmakingsDate = false;
        let isBezwaartermijnFound = false;
        for (i = 0; i < alineas.length; i += 1) {
            alinea = alineas[i];
            if (alinea.childNodes.length > 0) {
                for (j = 0; j < alinea.childNodes.length; j += 1) {
                    if (alinea.childNodes[j].nodeName === "#text") {
                        datumBekendgemaakt = getDateFromText(alinea.childNodes[j].nodeValue.trim(), isNextValueBekendmakingsDate, isStop);
                        isNextValueBekendmakingsDate = datumBekendgemaakt.isNextValueBekendmakingsDate;
                        if (datumBekendgemaakt.isValid) {
                            isBezwaartermijnFound = true;
                            let deadline = new Date(datumBekendgemaakt.date.getTime());
                            let dateLabel = "";
                            if (datumBekendgemaakt.isDateOfDeadline) {
                                // An inclusive date equals the deadline shown below; only a "before" date differs from it.
                                if (datumBekendgemaakt.isExclusiveDeadline) {
                                    dateLabel = "In publicatie genoemde grensdatum (vóór): ";
                                    deadline.setDate(deadline.getDate() - 1);
                                }
                            } else {
                                const isStartDate = datumBekendgemaakt.isObjectionStartDate || isStop;
                                dateLabel =
                                    isStop ? "Start terinzagelegging: "
                                    : isStartDate ? "Start bezwaartermijn: "
                                    : "Bekendgemaakt aan belanghebbende: ";
                                // Six weeks from the day after notification, or from a stated start day.
                                deadline.setDate(deadline.getDate() + (isStartDate ? 41 : 42));
                                deadline = extendLegalDeadline(deadline);
                            }
                            resterendAantalDagenBezwaartermijn = getCalendarDaysDifference(new Date(), deadline) + 1;
                            textToShow =
                                getPublishedText(publication) +
                                "\n" +
                                (dateLabel === "" ? "" : dateLabel + datumBekendgemaakt.date.toLocaleDateString("nl-NL", dateFormatOptions) + ".\n") +
                                (isStop ? "Indicatieve einddatum bij zes weken: " : "Einddatum voor bezwaar (tot en met): ") +
                                deadline.toLocaleDateString("nl-NL", dateFormatOptions) +
                                ".";
                            textToShowBold =
                                resterendAantalDagenBezwaartermijn > 0 ?
                                    (isStop ? "Resterend aantal dagen bij zes weken: " : "Resterend aantal dagen voor bezwaar: ") +
                                    resterendAantalDagenBezwaartermijn +
                                    "."
                                :   "Geen bezwaar meer mogelijk.";
                        }
                        break;
                    }
                }
            }
        }
        if (!isBezwaartermijnFound) {
            textToShow = getPublishedText(publication);
        }
        showBezwaartermijn(licenseId, textToShow, textToShowBold);
    }

    /**
     * Tell in the popup that the bezwaartermijn could not be retrieved. Without this message an outage
     * of the government API looks the same as a publication without a bezwaartermijn.
     * @param {string} licenseId License ID.
     * @param {!object} publication Publication object.
     * @returns {void}
     */
    function showBezwaartermijnUnavailable(licenseId, publication) {
        const licenseIdElm = getDetailElement(licenseId);
        // The popup can be closed already, or filled by a response that did arrive.
        if (licenseIdElm === null || licenseIdElm.textContent.trim() !== "") {
            return;
        }
        licenseIdElm.textContent = getPublishedText(publication);
        licenseIdElm.appendChild(document.createElement("br"));
        const bold = document.createElement("b");
        bold.textContent =
            "Een eventuele bezwaartermijn kon niet worden opgehaald bij de overheid. Probeer het later opnieuw of bekijk de officiële bekendmaking.";
        licenseIdElm.appendChild(bold);
        licenseIdElm.appendChild(document.createElement("br"));
        licenseIdElm.appendChild(document.createElement("br"));
    }

    /**
     * Show a publication of which the bezwaartermijn has passed, without calling the government API.
     * "No longer possible" is only shown for a clear decision: regulations were never open to objection.
     * @param {string} licenseId License ID.
     * @param {!object} publication Publication object.
     * @returns {void}
     */
    function showExpiredBezwaartermijn(licenseId, publication) {
        const title = publication.title.toLowerCase();
        const isDecision =
            isObjectionProcedure(publication) &&
            /besluit|beschikking|verleen|verlening|geweigerd|weigering|vergund|vergunning|ontheffing/.test(title) &&
            !/verordening|beleidsregel|regeling|mandaat|volmacht|bestemmingsplan|omgevingsplan|besluitenlijst|vergunnings?vrij/.test(title);
        showBezwaartermijn(licenseId, getPublishedText(publication), isDecision ? "Geen bezwaar meer mogelijk." : "");
    }

    /**
     * Show the bezwaartermijn in the popup. The date in the metadata takes precedence. Without it, the government API
     * is called for the text of the publication, to get the date the license is granted.
     * @param {string} licenseId License ID.
     * @param {!object} publication Publication object.
     * @returns {void}
     */
    function collectBezwaartermijn(licenseId, publication) {
        const objectionDeadline = getObjectionDeadline(publication);
        if (objectionDeadline !== null) {
            showObjectionDeadline(licenseId, publication, objectionDeadline);
            return;
        }
        // The period is six weeks and starts around the publication date, so after three months it has passed.
        if (getCalendarDaysDifference(publication.date, new Date()) > 92) {
            showExpiredBezwaartermijn(licenseId, publication);
            return;
        }
        // getUrlApi() stores "UNAVAILABLE" when the publication URL is not a
        // recognised zoek.officielebekendmakingen.nl link. The history files are
        // written by a different tool (scripts/fetch_history.py), which stores
        // an empty string in that situation, so both have to be rejected here.
        // Passing "" to fetch() would request the current page and then try to
        // parse the HTML of this app as a publication.
        if (!publication.urlApi || publication.urlApi === "UNAVAILABLE") {
            console.error("Unable to get data for license " + publication.urlDoc);
            return;
        }
        // Endpoint: https://repository.overheid.nl/frbr/officielepublicaties/gmb/2022/gmb-2022-425209/1/xml/gmb-2022-425209.xml
        console.debug("Retrieving " + publication.urlApi + "..");
        // During an outage the API can take minutes to fail. The request is not aborted: when the
        // response arrives after all, it replaces the message.
        const timeoutId = globalThis.setTimeout(function () {
            showBezwaartermijnUnavailable(licenseId, publication);
        }, 10000);
        fetch(publication.urlApi, {
            "method": "GET"
        })
            .then(function (response) {
                if (!response.ok) {
                    throw new Error("HTTP " + response.status + " for " + publication.urlApi);
                }
                return response.text();
            })
            .then(function (xml) {
                globalThis.clearTimeout(timeoutId);
                parseBekendmaking(xml, publication, licenseId);
            })
            .catch(function (error) {
                globalThis.clearTimeout(timeoutId);
                console.error(error);
                showBezwaartermijnUnavailable(licenseId, publication);
            });
    }

    /**
     * Create the option of a drop down element. This is used for the municipality drop down and the period drop down.
     * @param {string} value Key.
     * @param {string} displayValue Value.
     * @param {boolean} isSelected Selected or not?
     * @returns {!HTMLOptionElement} Option element.
     */
    function createOption(value, displayValue, isSelected) {
        const option = document.createElement("option");
        option.text = displayValue;
        option.value = value;
        if (isSelected) {
            option.selected = true;
        }
        return option;
    }

    /**
     * Create the spinner shown when retrieving all licenses. This is shown in the center right.
     * @returns {void}
     */
    function createMapsControlLoadingIndicator() {
        const controlDiv = document.createElement("div"); // Create a DIV to attach the control UI to the Map.
        controlDiv.appendChild(appState.loadingIndicator);
        appState.map.controls[google.maps.ControlPosition.RIGHT_CENTER].push(controlDiv);
    }

    /**
     * Pass scrolling on a control to the map behind it. A pinch on a touchpad arrives as a wheel event too,
     * and the browser would zoom the whole page instead of the map.
     * @param {!WheelEvent} event Wheel event on one of our own controls.
     * @returns {void}
     */
    function forwardWheelToMap(event) {
        const control = event.currentTarget;
        const elementBehind = document.elementsFromPoint(event.clientX, event.clientY).find(function (element) {
            // Skip the control, what it is in, and what is in it (the icon of a button)
            return !element.contains(control) && !control.contains(element);
        });
        if (elementBehind) {
            event.preventDefault();
            event.stopPropagation();
            elementBehind.dispatchEvent(new WheelEvent("wheel", event));
        }
    }

    /**
     * Let a pinch on the site info below the map zoom the middle of the map, instead of the whole page.
     * Normal scrolling is left alone, because the site info has a scrollbar of its own.
     * @param {!WheelEvent} event Wheel event on the site info. A pinch on a touchpad has ctrlKey set.
     * @returns {void}
     */
    function forwardPinchToMap(event) {
        if (!event.ctrlKey) {
            return;
        }
        const mapElm = document.getElementById("map");
        const bounds = mapElm.getBoundingClientRect();
        const clientX = bounds.left + bounds.width / 2;
        const clientY = bounds.top + bounds.height / 2;
        // An open info window keeps the wheel events to itself, so skip it.
        const target = document.elementsFromPoint(clientX, clientY).find(function (element) {
            return mapElm.contains(element) && element.closest(".gm-style-iw-a") === null;
        });
        if (target) {
            event.preventDefault();
            target.dispatchEvent(
                new WheelEvent("wheel", {
                    "bubbles": true,
                    "cancelable": true,
                    "clientX": clientX,
                    "clientY": clientY,
                    "ctrlKey": true,
                    "deltaMode": event.deltaMode,
                    "deltaY": event.deltaY
                })
            );
        }
    }

    /**
     * Create the drop down with all municipalities, provinces and water boards of The Netherlands.
     * Uses an input + datalist so the user can type to filter the list.
     * @returns {void}
     */
    function createMapsControlMunicipalities() {
        const controlDiv = document.createElement("div"); // Create a DIV to attach the control UI to the Map.
        const label = document.createElement("label");
        label.htmlFor = "idCbxMunicipality";
        label.className = "srOnly";
        label.textContent = "Gemeente, provincie of waterschap selecteren";
        const combobox = document.createElement("input");
        const datalist = document.createElement("datalist");
        const municipalityNames = Object.keys(appState.municipalities);
        const originToMunicipality = getOriginToMunicipality();
        const datalistId = "idDlMunicipality";
        combobox.id = "idCbxMunicipality";
        combobox.title = "Gemeente, provincie of waterschap selecteren";
        combobox.type = "text";
        combobox.setAttribute("list", datalistId);
        combobox.setAttribute("autocomplete", "off");
        combobox.setAttribute("spellcheck", "false");
        combobox.placeholder = "Zoek gemeente, provincie\u2026";
        combobox.value = appState.activeMunicipality;
        datalist.id = datalistId;
        municipalityNames.forEach(function (municipalityName) {
            const option = document.createElement("option");
            option.value = municipalityName;
            if (getLocationType(municipalityName) === "waterschap" && !municipalityName.startsWith("Waterschap")) {
                // Also find Hoogheemraadschap van Delfland and Wetterskip Fryslân with "waterschap":
                option.label = municipalityName + " (waterschap)";
            }
            datalist.appendChild(option);
        });
        // Add origin (former) municipality names to the datalist
        Object.keys(originToMunicipality)
            .sort()
            .forEach(function (originName) {
                const mergedName = originToMunicipality[originName];
                const option = document.createElement("option");
                option.value = originName;
                option.label = originName + " (\u2192 " + mergedName + ")";
                datalist.appendChild(option);
            });
        combobox.addEventListener("change", function () {
            // Resolve origin (former) municipality names to their merged municipality
            if (originToMunicipality[combobox.value] !== undefined) {
                combobox.value = originToMunicipality[combobox.value];
            }
            // Only act on a valid municipality; otherwise revert.
            if (appState.municipalities[combobox.value] === undefined) {
                combobox.value = appState.activeMunicipality;
            } else {
                loadData(true);
            }
        });
        // Picking an option from the datalist only fires "input"; "change" waits for Enter or blur.
        // Leave the field right away, so "change" fires and the data is loaded immediately.
        // Typing always has another inputType, so "Bergen" doesn't interrupt "Bergen op Zoom".
        combobox.addEventListener("input", function (event) {
            const isOptionPicked = event.inputType === undefined || event.inputType === "insertReplacementText";
            if (isOptionPicked && (appState.municipalities[combobox.value] !== undefined || originToMunicipality[combobox.value] !== undefined)) {
                combobox.blur();
            }
        });
        // Clear the field on focus so the full list is shown again (Chrome/Edge).
        combobox.addEventListener("focus", function () {
            combobox.dataset.previousValue = combobox.value;
            combobox.value = "";
        });
        combobox.addEventListener("blur", function () {
            if (
                combobox.value === "" ||
                (appState.municipalities[combobox.value] === undefined && originToMunicipality[combobox.value] === undefined)
            ) {
                combobox.value = combobox.dataset.previousValue || appState.activeMunicipality;
            }
        });
        combobox.addEventListener("wheel", forwardWheelToMap, { "passive": false });
        combobox.classList.add("controlStyle");
        combobox.classList.add("municipalityCombo");
        controlDiv.appendChild(label);
        controlDiv.appendChild(combobox);
        controlDiv.appendChild(datalist);
        appState.map.controls[google.maps.ControlPosition.TOP_CENTER].push(controlDiv);
    }

    /**
     * Create the drop down with time filter. This is shown in the bottom center.
     * @returns {void}
     */
    function createMapsControlPeriods() {
        /**
         * Get the period to select based on the URL parameter or the default value.
         * @returns {string} Period key.
         */
        function getPeriodToSelect() {
            if (globalThis.URLSearchParams) {
                const urlSearchParams = new globalThis.URLSearchParams(globalThis.location.search);
                const periodParam = urlSearchParams.get("period");
                if (periodParam) {
                    // Verify if the period is valid:
                    const periodKeys = appState.periods.map(function (period) {
                        return period.key;
                    });
                    if (periodKeys.includes(periodParam)) {
                        appState.initialPeriod = periodParam;
                        console.log("Adjusted period from URL: " + periodParam);
                    } else {
                        updateUrlForPeriod(appState.initialPeriod);
                        console.error("Invalid period in URL");
                    }
                }
            }
            return appState.initialPeriod;
        }

        // Get the period from the URL parameter or the configured default:
        const selectedPeriod = getPeriodToSelect();

        const controlDiv = document.createElement("div"); // Create a DIV to attach the control UI to the Map.
        const periodLabel = document.createElement("label");
        periodLabel.htmlFor = "idCbxPeriod";
        periodLabel.className = "srOnly";
        periodLabel.textContent = "Periode van de bekendmaking selecteren";
        const combobox = document.createElement("select");
        combobox.id = "idCbxPeriod";
        combobox.title = "Periode van de bekendmaking selecteren";
        // Group periods: recent periods first, then historical months grouped by year.
        let currentOptGroup = null;
        let currentYear = null;
        appState.periods.forEach(function (period) {
            if (isHistoricalPeriod(period.key)) {
                const year = period.key.substring(0, 4);
                if (year !== currentYear) {
                    currentOptGroup = document.createElement("optgroup");
                    currentOptGroup.label = year;
                    currentYear = year;
                    combobox.appendChild(currentOptGroup);
                }
            } else {
                // First time we encounter recent periods: create the "Recente publicaties" group.
                if (currentOptGroup === null || currentYear !== null) {
                    currentOptGroup = document.createElement("optgroup");
                    currentOptGroup.label = "Recente publicaties";
                    currentYear = null;
                    combobox.appendChild(currentOptGroup);
                }
            }
            currentOptGroup.appendChild(createOption(period.key, period.val, period.key === selectedPeriod));
        });
        combobox.addEventListener("change", updatePeriodFilter);
        combobox.addEventListener("wheel", forwardWheelToMap, { "passive": false });
        combobox.classList.add("controlStyle");
        controlDiv.appendChild(periodLabel);
        controlDiv.appendChild(combobox);
        appState.map.controls[google.maps.ControlPosition.BOTTOM_CENTER].push(controlDiv);
    }

    /**
     * Create the elements on the map. This includes the loading indicator, the municipality drop down and the period drop down.
     * https://developers.google.com/maps/documentation/javascript/examples/control-custom
     * @returns {void}
     */
    function createMapsControls() {
        createMapsControlLoadingIndicator();
        createMapsControlMunicipalities();
        createMapsControlPeriods();
        createMapsControlLocation();
    }

    /**
     * Create the button that moves the map to the visitor. This is shown in the bottom right.
     * @returns {void}
     */
    function createMapsControlLocation() {
        if (!navigator.geolocation) {
            return;
        }
        const controlDiv = document.createElement("div"); // Create a DIV to attach the control UI to the Map.
        const button = document.createElement("button");
        button.type = "button";
        button.title = "Mijn locatie";
        button.setAttribute("aria-label", "Mijn locatie");
        button.className = "locationButton";
        button.innerHTML =
            '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
            '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>' +
            '<path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg>';
        button.addEventListener("click", showDeviceLocation);
        button.addEventListener("wheel", forwardWheelToMap, { "passive": false });
        controlDiv.appendChild(button);
        appState.map.controls[google.maps.ControlPosition.RIGHT_BOTTOM].push(controlDiv);
    }

    /**
     * Parse the license ID. This is the last part of the URL.
     * Options: https://zoek.officielebekendmakingen.nl/prb-2023-962.html
     *          https://zoek.officielebekendmakingen.nl/gmb-2023-56454.html
     *          https://zoek.officielebekendmakingen.nl/wsb-2023-801.html
     *          https://zoek.officielebekendmakingen.nl/stcrt-2023-128.html
     * @param {string} websiteUrl Link to document.
     * @returns {string|boolean} License ID or false.
     */
    function getLicenseIdFromUrl(websiteUrl) {
        const startOfUrl = "https://zoek.officielebekendmakingen.nl/";
        const endOfUrl = ".html";
        if (websiteUrl && websiteUrl.startsWith(startOfUrl)) {
            return websiteUrl.substring(startOfUrl.length, websiteUrl.length - endOfUrl.length);
        }
        return false;
    }

    /**
     * Choose what image to use for a license type.
     * Text mining to get distinguish the different license states and types
     * Images are converted to SVG using https://png2svg.com/
     * Resized to 35x45 using https://www.iloveimg.com/resize-image/resize-svg#resize-options,pixels
     * Optimized using https://svgoptimizer.com/
     * @param {string} title Name of permit.
     * @param {string} type Permit type.
     * @returns {string} Icon file name without extension.
     */
    function getIconName(title, type) {
        // An example of every icon. The period is needed: without it, only the last 14 days are loaded.
        // - aanvraag: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-534553
        // - ingetrokken: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-510001
        // - bar: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-508673
        // - evenement: https://bouwmelding.nl/?in=Eindhoven&period=2026-11&pub=gmb-2026-512694
        // - hotel: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-510330
        // - boomkap: https://bouwmelding.nl/?in=Apeldoorn&period=2026-11&pub=gmb-2026-509636
        // - laadpaal: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-512236
        // - tvm: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-508502
        // - gehandicapten: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-510405
        // - verkeer: https://bouwmelding.nl/?in=Haarlem&period=2026-11&pub=gmb-2026-509365
        // - omgevingsplan: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-535788
        // - uitschrijving: https://bouwmelding.nl/?in=Deventer&period=2026-11&pub=gmb-2026-512248
        // - kamerverhuur: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-512799
        // - boot: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-512054
        // - reclame: https://bouwmelding.nl/?in=Leiden&period=2026-11&pub=gmb-2026-543958
        // - milieu: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-535018
        // - constructie: https://bouwmelding.nl/?in=Apeldoorn&period=2026-11&pub=gmb-2026-509565
        // - camera: https://bouwmelding.nl/?in=Gouda&period=2026-11&pub=gmb-2026-528825
        // - kansspel: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-547923
        // - voertuigwrak: https://bouwmelding.nl/?in=Gouda&period=2026-11&pub=gmb-2026-535662
        // - standplaats: https://bouwmelding.nl/?in=Deventer&period=2026-11&pub=gmb-2026-526295
        // - container: https://bouwmelding.nl/?in=Eindhoven&period=2026-11&pub=gmb-2026-509956
        // - grond: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-536741
        // - kabels: https://bouwmelding.nl/?in=Harlingen&period=2026-11&pub=gmb-2026-556242
        // - wetboek: https://bouwmelding.nl/?in=Amsterdam&period=2026-11&pub=gmb-2026-550242
        const exploitatievergunningen = ["brandveilig gebruik"];
        const milieuvergunningen = ["milieu", "natuur"];
        const verkeersvergunningen = ["uitweg en inrit"];
        const bouwvergunningen = ["bouwen", "slopen"];
        const regelgeving = [
            "algemeen verbindend voorschrift (verordening)",
            "beleidsregel",
            "delegatie- of mandaatbesluit",
            "gemeenschappelijke regeling",
            "participatie",
            "vergadering of stuk van het bestuur",
            "verkiezingen"
        ];
        title = title.toLowerCase();
        if (
            (title.includes("aanvraag") && !title.includes("besluit op aanvraag") && !title.includes("intrekking aanvraag")) ||
            title.includes("verlenging") ||
            title.includes("aangevraagde omgevingsvergunning") ||
            title.includes("opschorten beslistermijn")
        ) {
            return "aanvraag"; // Halfwitty, CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0, via Wikimedia Commons
        }
        if (title.includes("intrekken") || title.includes("buiten behandeling") || title.includes("intrekking")) {
            return "ingetrokken";
        }
        if (exploitatievergunningen.includes(type) || title.includes("exploitatievergunning") || title.includes("alcoholwetvergunning")) {
            return "bar";
        }
        if (title.includes("evenement") || title.includes("loterij")) {
            return "evenement";
        }
        if (title.includes("bed & breakfast") || title.includes("vakantieverhuur")) {
            return "hotel";
        }
        if (type === "kappen" || title.includes("houtopstand") || title.includes("(kap)")) {
            return "boomkap";
        }
        if (type === "laadpaal" || title.includes("oplaadplaats") || title.includes("opladen") || title.includes("laadpaal")) {
            return "laadpaal";
        }
        if (type === "tvm" || title.includes("apv vergunning") || title.includes("parkeervakken") || title.includes("tvm")) {
            // Verify this after 'laadpaal':
            return "tvm";
        }
        if (!regelgeving.includes(type) && /(gehandicapten|invaliden) ?parkeerpl/.test(title)) {
            // Verify this before 'verkeer', because most of these are a verkeersbesluit:
            return "gehandicapten";
        }
        if (type === "verkeersbesluit" || verkeersvergunningen.includes(type)) {
            // Verify this after 'parkeervakken/tvm':
            return "verkeer";
        }
        if (type === "ruimtelijk plan of omgevingsdocument") {
            return "omgevingsplan";
        }
        if (type === "uitschrijving basisregistratie personen") {
            return "uitschrijving";
        }
        if (title.includes("onttrekkingsvergunning") || title.includes("omzettingsvergunning")) {
            return "kamerverhuur"; // EpicPupper, CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0, via Wikimedia Commons
        }
        if (
            type === "vergunning voor activiteiten op of in oppervlaktewater" ||
            type === "melding van activiteiten op of in oppervlaktewater" ||
            /oppervlaktewater|vaarwater|waterperceel|ligplaats|woonbo[ot]|woonsch[ie]p(en)?\b|vaartuig|wrakkenwet|watergang|aanlegsteiger|beschoeiing|\bwater(?=$|[\s,.;:)])/.test(
                title.replace(/hemel ?water|grond ?water|afval ?water|verbrandingsmotoren.*$/g, "")
            )
        ) {
            // Not just "water", because that also matches Oudewater, Wateringen and waterzorgheffing:
            return "boot"; // Barbetorte, CC BY-SA 3.0 https://creativecommons.org/licenses/by-sa/3.0, via Wikimedia Commons
        }
        if (type === "reclame") {
            return "reclame"; // Verdy_p (complete construction and vectorisation, based on mathematical properties of the symbol, and not drawn manually, and then manually edited without using any SVG editor)., Public domain, via Wikimedia Commons
        }
        if (milieuvergunningen.includes(type)) {
            return "milieu";
        }
        if (bouwvergunningen.includes(type)) {
            return "constructie";
        }
        if (
            (type === "participatie" || !regelgeving.includes(type)) &&
            /bestemmingsplan|omgevingsvisie|omgevingsprogramma|voorbereidingsbesluit|(wijziging(en)?|wijzigen|ontwerp|vaststelling|vaststellen|vastgesteld)( van)?( het| de)?[ -]?(tam-)?omgevingsplan|omgevingsplanwijziging|wijzigingsbesluit omgevingsplan/.test(
                title
            ) &&
            !/vergunning|melding|afwijk|subsidie/.test(title)
        ) {
            // Verify this before the regulations, because residents can respond to a plan (participatie):
            return "omgevingsplan";
        }
        // The type is not specific enough. Rules and policy keep the book, whatever their subject is:
        if (regelgeving.includes(type) || /subsidie|belasting(en)?\b/.test(title)) {
            return "wetboek";
        }
        if (
            /vertrokken .*onbekend|onbekende? (bestemming|adres)|basisregistratie personen|adresgegevens/.test(title) &&
            !title.includes("toezichthouder")
        ) {
            return "uitschrijving";
        }
        if (/cameratoezicht|cameragebied|bewakingscamera|toezichtcamera/.test(title)) {
            return "camera";
        }
        if (/kansspel|speelautoma|gokkast|aanwezigheidsvergunning/.test(title)) {
            // Verify this before 'bar', because most of these machines are in a bar:
            return "kansspel";
        }
        if (
            /voertuigwrak|autowrak|fietswrak|\bwrak(ken)?\b|weesfiets|recreatievoertuig/.test(title) ||
            (/\baanhang(er|wagen)s?\b|\bcaravans?\b|\bcampers?\b|voertuig|\bkenteken\b|\bfiets(en)?\b/.test(title) &&
                /bestuursdwang|verwijder|weghalen|wegslepen|weggesleept|te lang /.test(title))
        ) {
            return "voertuigwrak";
        }
        if (/toeristische verhuur|\bbed ?(and|en|&amp;) ?breakfast|\bb&b\b/.test(title)) {
            return "hotel";
        }
        if (/standplaats|\bventen\b|ventvergunning/.test(title)) {
            // Verify this before 'evenement', because these are often published as an event:
            return "standplaats";
        }
        if (type.startsWith("evenement")) {
            return "evenement";
        }
        if (type.startsWith("exploitatie") || /\balcohol|\bhoreca|\bterrasvergunning/.test(title)) {
            return "bar";
        }
        if (/festiviteit|carbid/.test(title)) {
            return "evenement";
        }
        if (/\b(kappen|vellen|kapvergunning|velvergunning|kapmelding)\b/.test(title)) {
            return "boomkap";
        }
        if (
            /kamerverhuur|kamerbewoning|woonvorming|opkoopbescherming|leegstands?wet|verhuurvergunning|woningomzetting|woningonttrekking|woningsplitsing|splitsingsvergunning|splitsen van (de |een |het )?(bestaande )?(boven|beneden)?(woning|woonhuis|appartement)/.test(
                title
            )
        ) {
            return "kamerverhuur";
        }
        if (title.includes("tijdelijke verkeersmaatregel")) {
            return "tvm";
        }
        if (type === "verkeersbesluit of -mededeling" || /\b(in|uit)rit(ten)?\b|\buitweg(en)?\b|verkeersbesluit/.test(title)) {
            return "verkeer";
        }
        if (/reclame|spandoek|driehoeksbord/.test(title)) {
            return "reclame";
        }
        if (
            /containers?\b|steigers?\b|hoogwerker|verhuislift|bouwplaats|bouwkeet|schaftkeet|bouwobject|bouwmateria|bouwdepot|opslagdepot|bouwhek|afzethek|betonwagen|betonpomp|betonmixer|obstakels? op|kraan\b|\b(objecten|voorwerpen) (op|aan|in|boven) /.test(
                title
            )
        ) {
            return "container";
        }
        if (
            /gemeentegrond|didam[- ]arrest|snippergroen|restgroen|reststrook/.test(title) ||
            (!title.includes("omgevingsvergunning") &&
                /verkoop|verkopen|verhuur|verhuren|uitgifte|pacht|opstal|grondruil|koopovereenkomst|ingebruikgeving/.test(title) &&
                /\bgrond(en)?\b|bouwgrond|perceel|percelen|kavel|onroerende? (zaak|zaken|goed)/.test(title.replace(/op grond van/g, "")))
        ) {
            return "grond";
        }
        if (
            /\bbodem|grondwater|bagger|toepassen van grond|milieubelastend|activiteiten leefomgeving|milieumelding|sanering|stookontheffing|verbranden|maatwerkvoorschrift|mobiel breken|verbrandingsmotor|mobiele? puinbre|\blozen\b|\blozing/.test(
                title
            )
        ) {
            return "milieu";
        }
        if (
            /kabels?\b|kabelgoot|bekabeling|\bleiding(en)?\b|(gas|water|druk|riool|riolerings|transport|warmte|hoofd|huisaansluit)leiding(en)?\b|glasvezel|telecomkast|telecommunicatie|proefsleu|instemmingsbesluit|warmtenet/.test(
                title
            )
        ) {
            return "kabels";
        }
        if (
            /asbest|\bsloop|\bslopen\b/.test(title) ||
            (type === "ruimtelijke ordening" &&
                /\b(ver|aan|uit|op)?bouw(en)?\b|nieuwbouw|dakkapel|dakopbouw|bijgebouw|schuur|kozijn|zonnepane|warmtepomp|gevel|erfafscheiding|carport|overkapping|fundering|veranda|constructie/.test(
                    title
                ))
        ) {
            return "constructie";
        }
        return "wetboek"; // By No machine-readable author provided. Chris-martin assumed (based on copyright claims). Own work assumed (based on copyright claims)., CC BY-SA 3.0, https://commons.wikimedia.org/w/index.php?curid=1010176
        // "ruimtelijke ordening",
    }

    /**
     * When two licenses are on the same location, move the second, to see them both.
     * @param {!object} proposedCoordinate Coordinate to place marker.
     * @param {number=} scale Move further when the map is zoomed out, see getMapScale.
     * @returns {!object} Coordinate to place marker.
     */
    function findUniquePosition(proposedCoordinate, scale = 1) {
        /**
         * Key identifying one coordinate in appState.occupiedPositions.
         * @param {!object} coordinate The coordinate to describe.
         * @returns {string} The key.
         */
        function positionKey(coordinate) {
            return coordinate.lat + "|" + coordinate.lng;
        }

        const destinationCoordinate = {
            "lat": proposedCoordinate.lat,
            "lng": proposedCoordinate.lng
        };
        // The deviation from the original coordinate
        const latShift = 0.000017 * scale;
        const lngShift = 0.000016 * scale;
        // Pigeonhole bound: along a strictly monotonic shift sequence, an
        // unoccupied coordinate must be reached within one more step than there
        // are occupied ones.
        const maxIterations = appState.occupiedPositions.size + 1;
        let iterations = 0;
        while (appState.occupiedPositions.has(positionKey(destinationCoordinate))) {
            destinationCoordinate.lat = destinationCoordinate.lat + latShift;
            destinationCoordinate.lng = destinationCoordinate.lng + lngShift;
            iterations += 1;
            if (iterations > maxIterations) {
                // Defensive guard: should be unreachable given the pigeonhole
                // bound above. Log and return the current shifted position
                // rather than hanging the UI.
                console.error("findUniquePosition exceeded " + maxIterations + " iterations; returning shifted coordinate.");
                break;
            }
        }
        // Reserve it right away: the caller either places a marker here or
        // queues it in delayedMarkersArray, and both count as occupied.
        appState.occupiedPositions.add(positionKey(destinationCoordinate));
        return destinationCoordinate;
    }

    /**
     * Load period definitions and the default selection before initializing the map.
     * @param {!object} configuration Parsed periods.json.
     * @returns {void}
     */
    function configurePeriods(configuration) {
        if (!Array.isArray(configuration.periods) || !Number.isInteger(configuration.recentDays) || configuration.recentDays < 1) {
            throw new Error("Invalid period configuration");
        }
        const periodsByKey = new Map();
        for (const period of configuration.periods) {
            if (typeof period.key !== "string" || typeof period.val !== "string" || periodsByKey.has(period.key)) {
                throw new Error("Invalid or duplicate period key");
            }
            if (
                !isHistoricalPeriod(period.key) &&
                ((period.days !== null && (!Number.isInteger(period.days) || period.days < 0 || period.days > configuration.recentDays)) ||
                    typeof period.description !== "string")
            ) {
                throw new Error("Invalid recent period: " + period.key);
            }
            periodsByKey.set(period.key, period);
        }
        if (
            !periodsByKey.has(configuration.defaultPeriod) ||
            isHistoricalPeriod(configuration.defaultPeriod) ||
            periodsByKey.get("all")?.days !== null
        ) {
            throw new Error("Invalid default or unlimited period");
        }
        appState.periods = configuration.periods;
        appState.periodsByKey = periodsByKey;
        appState.initialPeriod = configuration.defaultPeriod;
        appState.recentDays = configuration.recentDays;
    }

    /**
     * Choose a shorter configured period when zooming out.
     * @param {number} zoom Current zoom level.
     * @param {string} currentKey Currently selected period.
     * @returns {?object} Target period definition, or null when no change is needed.
     */
    function getPeriodForZoom(zoom, currentKey) {
        const current = appState.periodsByKey.get(currentKey);
        if (!current || isHistoricalPeriod(currentKey)) {
            return null;
        }
        const zoomLimits = [
            [13, "3d"],
            [14, "7d"],
            [15, "14d"]
        ];
        for (const [maximumZoom, key] of zoomLimits) {
            const target = appState.periodsByKey.get(key);
            if (zoom <= maximumZoom && target && target.days !== null && (current.days === null || target.days < current.days)) {
                return target;
            }
        }
        return null;
    }

    /**
     * Set visibility of the markers, based on time filter.
     * @param {number} age Days in the past.
     * @param {string} periodToShow Selected period.
     * @returns {boolean} Is marker visible?
     */
    function isMarkerVisible(age, periodToShow) {
        const period = appState.periodsByKey.get(periodToShow);
        if (!period || isHistoricalPeriod(periodToShow) || period.days === null) {
            return true;
        }
        return age <= period.days;
    }

    /**
     * Create a marker icon.
     * @param {string} sourceUrl Link to marker image.
     * @param {number} width Width of the image.
     * @param {number} height Height of the image.
     * @param {string=} label Optional label.
     * @returns {!HTMLDivElement} Marker node containing the image.
     */
    function createMarkerIcon(sourceUrl, width, height, label) {
        const iconContainer = document.createElement("div");
        const icon = document.createElement("img");
        icon.src = sourceUrl;
        icon.crossOrigin = "anonymous"; // Fix OpaqueResponseBlocking when using icons hosted on another domain, to allow canvas extraction for color shifting on hover.
        icon.width = width;
        icon.height = height;
        icon.alt = "";
        iconContainer.appendChild(icon);
        if (label === undefined) {
            return iconContainer;
        }
        iconContainer.classList.add("municipalityContainer");
        const labelContainer = document.createElement("div");
        labelContainer.classList.add("municipalityLabel");
        if (label.includes("\n")) {
            labelContainer.classList.add("municipalityLabelLines");
        }
        labelContainer.textContent = label;
        iconContainer.appendChild(labelContainer);
        return iconContainer;
    }

    /**
     * Add a marker to the map.
     * @param {!object} publication Publication object.
     * @param {string} periodToShow Selected period.
     * @param {!object} position Coordinate.
     * @returns {!object} Marker object. This is used to remove the marker later.
     */
    function addMarker(publication, periodToShow, position) {
        // 2022-09-05T09:04:57.175Z;
        // https://zoek.officielebekendmakingen.nl/gmb-2022-396401.html;
        // "Besluit apv vergunning Verleend Monnikendammerweg 27";
        // "TVM- 7 PV reserveren - Monnikendammerweg 27-37 - 03-07/10/2022, Monnikendammerweg 27";
        // 125171;
        // 488983
        // https://developers.google.com/maps/documentation/javascript/reference/advanced-markers#AdvancedMarkerElementOptions
        const age = getDaysPassed(publication.date);
        const iconName = getIconName(publication.title, publication.type);
        const markerZIndex = getMarkerZIndex(publication);
        const marker = new AdvancedMarkerElement({
            "map": isMarkerVisible(age, periodToShow) ? appState.map : null,
            "gmpClickable": true,
            "position": position,
            "content": createMarkerIcon(cdnHost + "/img/" + iconName + ".png", 35, 45),
            "zIndex": markerZIndex,
            "title": publication.title
        });

        /**
         * Handles the click event. Show the info window.
         */
        function onClick() {
            const licenseId = getLicenseIdFromUrl(publication.urlDoc);
            // Supported is "Gemeentelijk blad (gmb)", "Provinciaal blad (prb)", "Waterschapsblad (wsb) and Staatscourant (stcrt)"
            // Options: https://zoek.officielebekendmakingen.nl/prb-2023-962.html
            //          https://zoek.officielebekendmakingen.nl/gmb-2023-56454.html
            //          https://zoek.officielebekendmakingen.nl/wsb-2023-801.html
            //          https://zoek.officielebekendmakingen.nl/stcrt-2023-128.html
            // Not supported:
            //          https://www.zaanstad.nl/mozard/!suite42.scherm1260?mObj=211278
            //          https://bekendmakingen.amsterdam.nl/bekendmakingen/overige/decos/C174AC3CD0754F9089D1553C31CD5B7A
            if (licenseId === false) {
                // Errors:  https://www.zaanstad.nl/mozard/!suite42.scherm1260?mObj=211278
                //          https://bekendmakingen.amsterdam.nl/bekendmakingen/overige/decos/C174AC3CD0754F9089D1553C31CD5B7A
                showInfoWindow(marker, iconName, publication.title, publication.description, publication.urlDoc, null);
            } else {
                showInfoWindow(marker, iconName, publication.title, publication.description, publication.urlDoc, licenseId);
                collectBezwaartermijn(licenseId, publication);
            }
        }

        /**
         * Handles the hover event. Highlight the icon (and related icons) on hover.
         */
        let relatedMarkerImgs = null;
        /**
         * Get the marker images for all markers sharing the same publication URL.
         * @returns {Array} Array of img elements for related markers.
         */
        function getRelatedMarkerImgs() {
            if (relatedMarkerImgs === null) {
                relatedMarkerImgs = appState.markersArray
                    .filter(function (markerObject) {
                        return markerObject.url === publication.urlDoc;
                    })
                    .map(function (markerObject) {
                        return markerObject.marker.content.getElementsByTagName("img")[0];
                    });
            }
            return relatedMarkerImgs;
        }

        /**
         * Handles the mouse over event.
         * @param {!Event} event Mouse event.
         * @returns {void}
         */
        function handleMarkerMouseMove(event) {
            let src;
            // Determine if this is MouseOver, or MouseOut
            switch (event.type) {
                case "mouseover":
                    src = cdnHost + "/img/" + iconName + "-highlight.png";
                    break;
                case "mouseout":
                    src = cdnHost + "/img/" + iconName + ".png";
                    break;
                default:
                    src = "";
                    console.error("Unexpected event type: " + event.type);
            }
            getRelatedMarkerImgs().forEach(function (img) {
                img.src = src;
            });
        }

        const markerObject = {
            "url": publication.urlDoc,
            "age": age,
            "position": position,
            "isSvg": true,
            "marker": marker,
            "openPublication": onClick
        };
        appState.markersArray.push(markerObject);
        marker.addEventListener("gmp-click", onClick);
        // Highlight the icon (and related icons) on hover
        marker.content.addEventListener("mouseover", handleMarkerMouseMove);
        marker.content.addEventListener("mouseout", handleMarkerMouseMove);
        return markerObject;
    }

    /**
     * If visible, create the marker. Otherwise move it to a list and show it when the map is scrolled.
     * This reduces load in the browser.
     * @param {!object} publication Publication object.
     * @param {string} periodToShow Selected period.
     * @param {!object} position Coordinate.
     * @param {?object|undefined} bounds Visible map. Undefined until the map is drawn for the first time.
     * @returns {void}
     */
    function prepareToAddMarker(publication, periodToShow, position, bounds) {
        // Publications can arrive before the first "idle" of the map, when getBounds() is still undefined.
        // Those are delayed as well: the idle handler adds them once the map is drawn.
        if (bounds && bounds.contains(position)) {
            addMarker(publication, periodToShow, position);
        } else {
            appState.delayedMarkersArray.push({
                "publication": publication,
                "position": position
            });
        }
    }

    /**
     * Checks if a value represents a historical period. Historical periods are noted like '2023-11'.
     * @param {string} value The value to check.
     * @returns {boolean} Returns true if the value represents a historical period, otherwise returns false.
     */
    function isHistoricalPeriod(value) {
        // Values of historical periods are notated like '2023-03'
        return /^\d{4}-\d{2}$/.test(value);
    }

    /**
     * Update the site info bar with the active location and period description.
     * @returns {void}
     */
    function updateSiteInfo() {
        const siteInfoElm = document.getElementById("siteInfo");
        if (!siteInfoElm) {
            return;
        }
        const boldTitle = document.createElement("strong");
        boldTitle.textContent = "Bekendmakingen op kaart";
        const municipalityLink = document.createElement("a");
        const municipalityUrl = appState.municipalities[appState.activeMunicipality]?.url;
        const parsedUrl = parseHttpUrl(municipalityUrl);
        if (parsedUrl !== null) {
            municipalityLink.href = parsedUrl.href;
            municipalityLink.target = "_blank";
            municipalityLink.rel = "noopener noreferrer";
        }
        const boldMunicipality = document.createElement("strong");
        boldMunicipality.textContent = appState.activeMunicipality;
        municipalityLink.appendChild(boldMunicipality);
        const periodFilter = getPeriodFilter();
        const periodEntry = appState.periodsByKey.get(periodFilter.period);
        let periodText = "";
        if (isHistoricalPeriod(periodFilter.period)) {
            const periodLabel = periodEntry ? periodEntry.val : periodFilter.period;
            periodText = "Met bekendmakingen uit " + periodLabel.toLowerCase() + ".";
        } else if (periodEntry) {
            periodText = periodEntry.description;
        } else {
            console.error("Unknown period");
        }
        const regions = getSources(appState.activeMunicipality).slice(1).map(getNameWithType);
        const regionsText = regions.length === 0 ? "" : ", inclusief " + new Intl.ListFormat("nl").format(regions);
        const detailsElm = siteInfoElm.querySelector("details");
        const closeButton = siteInfoElm.querySelector(".closeButton"); // Only on the page of bouwmelding.nl, see hideSiteInfo.
        siteInfoElm.replaceChildren(
            boldTitle,
            " — Bekijk recent verleende vergunningen, aanvragen en andere bekendmakingen op de kaart. " +
                (getLocationType(appState.activeMunicipality) === "gemeente" ? "De gemeente " : ""),
            municipalityLink,
            " wordt nu getoond" + regionsText + ". " + periodText
        );
        if (closeButton) {
            siteInfoElm.prepend(closeButton);
        }
        if (detailsElm) {
            siteInfoElm.appendChild(detailsElm);
        }
    }

    /**
     * Hide the information below the map until the next page load. The search field stays. The page of bouwmelding.nl uses
     * this script as well, but has no #siteBar: there the close button is inside #siteInfo.
     * @returns {void}
     */
    function hideSiteInfo() {
        document.getElementById("siteInfo").hidden = true;
        document.getElementById("siteInfoClose").hidden = true;
    }

    /**
     * List the most recent publications of the shown municipality in the "Meer informatie" section.
     * @returns {void}
     */
    function updateRecentPublications() {
        const maxPublications = 10;
        const containerElm = document.getElementById("recentPublications");
        if (!containerElm) {
            return;
        }
        // Sort a copy, newest first: live publications are appended in batches.
        const recentPublications = appState.publicationsArray
            .slice()
            .sort(function (a, b) {
                return getMarkerZIndex(b) - getMarkerZIndex(a);
            })
            .slice(0, maxPublications);
        containerElm.replaceChildren();
        if (recentPublications.length === 0) {
            return;
        }
        const heading = document.createElement("h2");
        heading.textContent =
            "Nieuwste bekendmakingen " + (getLocationType(appState.activeMunicipality) === "gemeente" ? "in " : "van ") + appState.activeMunicipality;
        const list = document.createElement("ul");
        recentPublications.forEach(function (publication) {
            const item = document.createElement("li");
            const dateText = publication.date.toLocaleDateString("nl-NL", { "year": "numeric", "month": "long", "day": "numeric" });
            const parsedUrl = parseHttpUrl(publication.urlDoc);
            let titleElm = document.createElement("span");
            if (parsedUrl !== null) {
                titleElm = document.createElement("a");
                titleElm.href = parsedUrl.href;
                titleElm.target = "_blank";
                titleElm.rel = "noopener noreferrer";
            }
            titleElm.textContent = publication.title;
            item.append(dateText + ": ", titleElm);
            list.appendChild(item);
        });
        containerElm.append(heading, list);
    }

    /**
     * Determine what time filter must be used.
     * @returns {!object} Time filter.
     */
    function getPeriodFilter() {
        const periodElm = document.getElementById("idCbxPeriod");
        // Fall back to appState.initialPeriod when the combobox is not yet
        // in the DOM. The period control is added via map.controls.push(),
        // which is asynchronous, so during the initial loadData(true) call
        // the combobox can still be missing. Keep the selected initial period
        // so historical views are not accidentally filtered as recent data.
        const activePeriod = periodElm === null ? appState.initialPeriod : periodElm.value;
        const result = {
            "elm": periodElm,
            "period": activePeriod,
            "periodToShow": activePeriod,
            "isHistory": false
        };
        if (isHistoricalPeriod(activePeriod)) {
            result.periodToShow = "all";
            result.isHistory = true;
        }
        return result;
    }

    /**
     * Create (new) latitude/longitude object.
     * @param {string} locatiepunt Latitude/longitude. Input example: "52.35933 4.893097".
     * @returns {?object} Coordinate, or null when input cannot be parsed to two finite numbers.
     */
    function createCoordinate(locatiepunt) {
        // Tolerate "lat lng", "lat,lng", or any mix of whitespace/comma separators.
        const coordinate = String(locatiepunt)
            .split(/[\s,]+/)
            .filter(Boolean);
        const lat = parseFloat(coordinate[0]);
        const lng = parseFloat(coordinate[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            console.warn("createCoordinate: unparseable locatiepunt " + JSON.stringify(locatiepunt));
            return null;
        }
        return {
            "lat": lat,
            "lng": lng
        };
    }

    /**
     * Pick markerCount coordinates spread over the list, always including the
     * four outermost ones.
     *
     * Sampling by index alone moves nearly every marker to the densest part of
     * the list when a publication covers several separate areas, which shrinks
     * the area shown on the map. Measured over the publications with more than
     * a hundred coordinates, that cost up to 89% of the extent; holding on to
     * the extremes caps the loss at 45 metres.
     * @param {!Array<!object>} coordinates Coordinates of the publication.
     * @param {number} markerCount Number of coordinates to keep.
     * @returns {!Array<!object>} Coordinates to place a marker on.
     */
    function selectSpreadCoordinates(coordinates, markerCount) {
        const selected = new Set();
        let north = 0;
        let south = 0;
        let east = 0;
        let west = 0;
        let index;
        let i;
        for (i = 1; i < coordinates.length; i += 1) {
            if (coordinates[i].lat > coordinates[north].lat) {
                north = i;
            }
            if (coordinates[i].lat < coordinates[south].lat) {
                south = i;
            }
            if (coordinates[i].lng > coordinates[east].lng) {
                east = i;
            }
            if (coordinates[i].lng < coordinates[west].lng) {
                west = i;
            }
        }
        selected.add(coordinates[north]);
        selected.add(coordinates[south]);
        selected.add(coordinates[east]);
        selected.add(coordinates[west]);
        // Spread the remaining slots over the whole list. The bound i <
        // markerCount keeps the index inside the array, and the extremes were
        // added first, so they survive the slice below.
        const step = coordinates.length / markerCount;
        for (i = 0; selected.size < markerCount && i < markerCount; i += 1) {
            index = Math.floor(i * step);
            selected.add(coordinates[index]);
        }
        // The extremes alone can already exceed markerCount when it is below 4.
        return Array.from(selected).slice(0, markerCount);
    }

    /**
     * Describe the area the coordinates cover: its middle and its size.
     * @param {!Array<!object>} coordinates Coordinates of the publication.
     * @returns {!object} Object with "center" and "size" in meters.
     */
    function getCoveredArea(coordinates) {
        let north = coordinates[0].lat;
        let south = coordinates[0].lat;
        let east = coordinates[0].lng;
        let west = coordinates[0].lng;
        let i;
        for (i = 1; i < coordinates.length; i += 1) {
            north = Math.max(north, coordinates[i].lat);
            south = Math.min(south, coordinates[i].lat);
            east = Math.max(east, coordinates[i].lng);
            west = Math.min(west, coordinates[i].lng);
        }
        return {
            "center": {
                "lat": (north + south) / 2,
                "lng": (east + west) / 2
            },
            "size": computeDistanceBetween({ "lat": south, "lng": west }, { "lat": north, "lng": east })
        };
    }

    /**
     * Determine where to place the markers of one publication.
     *
     * A publication carries every vertex of its area, which runs into the
     * thousands for a polygon: one in Amsterdam has 3842 of them. A marker on
     * each is both slow and unreadable, so the number of markers follows the
     * size of the area instead: one per MARKER_SPACING_METERS of outline, at
     * least one and at most MAX_MARKERS_PER_PUBLICATION. A single address keeps
     * its one marker, a kilometres long cable trench gets a row of them.
     *
     * An area that is smaller than a marker icon is collapsed to a single
     * marker in its middle. Spreading the corners of a parcel of twenty by
     * thirty metres over four markers only stacks four identical icons on top
     * of each other, and the one in the middle is easier to hit.
     * @param {!Array<string>} locations Locations of the publication.
     * @param {number=} scale Place fewer markers when the map is zoomed out, see getMapScale.
     * @returns {!Array<!object>} Coordinates to place a marker on.
     */
    function limitLocations(locations, scale = 1) {
        const coordinates = [];
        let outlineLength = 0;
        let markerCount;
        let i;
        locations.forEach(function (locatiepunt) {
            const coordinate = createCoordinate(locatiepunt);
            if (coordinate === null) {
                console.warn("limitLocations: skipping unparseable location " + JSON.stringify(locatiepunt));
                return;
            }
            coordinates.push(coordinate);
        });
        if (coordinates.length <= 1) {
            return coordinates;
        }
        // Judged on how far apart the markers would end up, not on how many
        // there would be: two points that are kilometres apart also yield a low
        // marker count, and those must keep both of their markers.
        const area = getCoveredArea(coordinates);
        if (area.size < MARKER_MERGE_SIZE_METERS) {
            return [area.center];
        }
        for (i = 1; i < coordinates.length; i += 1) {
            outlineLength += computeDistanceBetween(coordinates[i - 1], coordinates[i]);
        }
        // Math.round of an outline shorter than half the spacing yields 0, so
        // the lower bound of 1 is what keeps a small parcel on the map.
        markerCount = Math.round(outlineLength / (MARKER_SPACING_METERS * scale));
        markerCount = Math.max(1, Math.min(MAX_MARKERS_PER_PUBLICATION, coordinates.length, markerCount));
        if (markerCount >= coordinates.length) {
            return coordinates;
        }
        return selectSpreadCoordinates(coordinates, markerCount);
    }

    /**
     * Add markers to the map, in chunks that hand the thread back to the
     * browser in between. Placing them all at once blocks the main thread for
     * seconds on a large municipality, and Google Maps needs that same thread
     * to draw its tiles, so until the loop finished the map stayed blank.
     * @param {number} startRecord Number of record of current batch.
     * @param {boolean} isMoreDataAvailable More to load?
     * @returns {void}
     */
    function addMarkers(startRecord, isMoreDataAvailable) {
        const publications = appState.publicationsArray;
        // Only log when there is something to add. The live request calls this
        // with startRecord = length + 1 when it found nothing new, which used
        // to print a backwards range like "Adding markers 381 to 380".
        if (startRecord <= publications.length) {
            console.log("Adding markers " + startRecord + " to " + publications.length);
        }
        // Place the markers in the order they are stacked (see getMarkerZIndex). Otherwise publications
        // without a location, which share one row, cover their neighbours on both sides and the row
        // seems to have gaps. Only the new records are sorted: the earlier ones are already placed.
        const newPublications = publications.splice(startRecord - 1).sort(function (a, b) {
            return getMarkerZIndex(a) - getMarkerZIndex(b);
        });
        newPublications.forEach(function (publication) {
            publications.push(publication);
        });
        updateRecentPublications();
        appState.isMoreDataExpected = isMoreDataAvailable;
        appState.activeMarkerRuns += 1;
        addMarkerChunk(publications, startRecord, publications.length);
    }

    /**
     * Wrap up one run of chunks.
     *
     * The loading indicator is only hidden once every run has finished, because
     * the live request can complete while the chunks of the history files are
     * still being placed. Its addMarkers call would otherwise clear the
     * indicator and mark the view as fully loaded halfway through.
     * @returns {void}
     */
    function finishMarkerRun() {
        appState.activeMarkerRuns -= 1;
        if (appState.activeMarkerRuns > 0 || appState.isMoreDataExpected) {
            return;
        }
        setLoadingIndicatorVisibility("hide");
        if (!appState.isHistoryActive) {
            appState.isFullyLoaded = true;
        }
        tryOpenPublicationFromUrl();
    }

    /**
     * Add one chunk of markers and schedule the next one.
     *
     * The publications array is passed along instead of read from appState, so
     * a chunk that is still scheduled when the user picks another municipality
     * or period sees that its list was replaced and stops. endRecord is fixed
     * when the chunks start, so publications appended in the meantime (the live
     * API response arriving on top of the history files) are left to the
     * addMarkers call that adds them.
     * @param {!Array<!object>} publications Publications this run belongs to.
     * @param {number} startRecord Number of record of current chunk.
     * @param {number} endRecord Number of the last record of this run.
     * @returns {void}
     */
    function addMarkerChunk(publications, startRecord, endRecord) {
        const periodFilter = getPeriodFilter();
        const bounds = appState.map.getBounds();
        const chunkEnd = Math.min(startRecord - 1 + MARKER_CHUNK_SIZE, endRecord);
        const scale = getMapScale(appState.activeMunicipality);
        let position;
        let i;
        let publication;
        if (publications !== appState.publicationsArray) {
            // Another municipality or period is being shown now. Only account
            // for the run; the view this one belongs to is gone, so it must not
            // hide the loading indicator of the view that replaced it.
            appState.activeMarkerRuns -= 1;
            return;
        }
        for (i = startRecord - 1; i < chunkEnd; i += 1) {
            publication = publications[i];
            try {
                if (publication.location.length === 0) {
                    // Take the center of the municipality, province or water board:
                    position = findUniquePosition(appState.municipalities[appState.activeMunicipality].center, scale);
                    prepareToAddMarker(publication, periodFilter.periodToShow, position, bounds);
                } else {
                    limitLocations(publication.location, scale).forEach(function (coordinate) {
                        position = findUniquePosition(coordinate);
                        prepareToAddMarker(publication, periodFilter.periodToShow, position, bounds);
                    });
                }
            } catch (e) {
                console.error(e);
                console.error(JSON.stringify(publication, null, 4));
            }
        }
        if (chunkEnd < endRecord) {
            globalThis.setTimeout(function () {
                addMarkerChunk(publications, chunkEnd + 1, endRecord);
            }, 0);
            return;
        }
        finishMarkerRun();
    }

    /**
     * If the URL contains ?pub=<licenseId>, locate the matching marker and
     * open its info-window using the same handler as a marker click.
     * Idempotent: does nothing if no parameter is present or no match is found.
     * @returns {void}
     */
    function tryOpenPublicationFromUrl() {
        if (!globalThis.URLSearchParams) {
            return;
        }
        const urlSearchParams = new globalThis.URLSearchParams(globalThis.location.search);
        const wantedLicenseId = urlSearchParams.get("pub");
        if (!wantedLicenseId) {
            return;
        }
        if (appState.openedPublicationLicenseId === wantedLicenseId) {
            return; // Already open
        }
        // 1. Look on the map first (markers currently rendered).
        const match = appState.markersArray.find(function (markerObject) {
            return getLicenseIdFromUrl(markerObject.url) === wantedLicenseId;
        });
        if (match) {
            console.log("Opening info-window for ?pub=" + wantedLicenseId);
            appState.openedPublicationLicenseId = wantedLicenseId;
            match.openPublication();
            return;
        }
        // 2. Not yet on the map: maybe it's in the delayed (off-screen) queue.
        //    Pan to its position so the "idle" handler will materialize it,
        //    then we run again on the next addMarkers/idle cycle.
        const delayed = appState.delayedMarkersArray.find(function (item) {
            return getLicenseIdFromUrl(item.publication.urlDoc) === wantedLicenseId;
        });
        if (delayed) {
            console.log("Panning to off-screen ?pub=" + wantedLicenseId);
            appState.map.panTo(delayed.position);
            return;
        }
        console.log("No marker (yet) for ?pub=" + wantedLicenseId);
    }

    /**
     * Get a function that tells if a municipality, province or water board is in or near the view.
     * @param {number} margin How far outside the view still counts, as part of its size.
     * @returns {?function(string): boolean} Function with the name as parameter, or null before the first "idle" of the map.
     */
    function getViewFilter(margin) {
        const bounds = appState.map.getBounds();
        if (!bounds) {
            return null;
        }
        const { north, south, east, west } = bounds.toJSON();
        const latMargin = (north - south) * margin;
        const lngMargin = (east - west) * margin;
        return function (municipalityName) {
            const municipalityObject = appState.municipalities[municipalityName];
            // A province or water board can have its marker beside the center, to keep it clear of the municipalities:
            const { lat, lng } = municipalityObject.marker || municipalityObject.center;
            return lat > south - latMargin && lat < north + latMargin && lng > west - lngMargin && lng < east + lngMargin;
        };
    }

    /**
     * Add the marker of a municipality, province or water board to the map.
     * @param {string} municipalityName Key in locations.json.
     * @returns {void}
     */
    function addMunicipalityMarker(municipalityName) {
        const municipalityObject = appState.municipalities[municipalityName];
        const iconUrl = cdnHost + "/img/" + getLocationType(municipalityName) + ".png";
        const marker = new AdvancedMarkerElement({
            "map": municipalityName === appState.hiddenMunicipality ? null : appState.map,
            "gmpClickable": true,
            "position": municipalityObject.marker || municipalityObject.center,
            "content": createMarkerIcon(iconUrl, 50, 61, getMarkerLabel(municipalityName)),
            "title": municipalityName
        });
        appState.municipalityMarkers.push({
            "municipalityName": municipalityName,
            "marker": marker,
            "iconUrl": iconUrl,
            // Loaded when the marker comes into view, see updateCoatsOfArms:
            "coatOfArms": null
        });
        marker.addEventListener("gmp-click", function () {
            const municipalityComboElm = document.getElementById("idCbxMunicipality");
            if (municipalityComboElm !== null) {
                municipalityComboElm.value = municipalityName;
            }
            appState.activeMunicipality = municipalityName;
            loadData(true);
        });
    }

    /**
     * Add the markers of the municipalities, provinces and water boards that came into view, each one only once. Zoomed out
     * that can be all of them, so they are added in chunks. Every chunk looks at the view of that moment.
     * @returns {void}
     */
    function addMunicipalityMarkersInView() {
        const isInView = getViewFilter(MUNICIPALITY_MARKER_VIEW_MARGIN);
        if (isInView === null || appState.isAddingMunicipalityMarkers) {
            return;
        }
        const names = appState.municipalitiesWithoutMarker.filter(isInView);
        const chunk = new Set(names.slice(0, MUNICIPALITY_MARKER_CHUNK_SIZE));
        if (chunk.size === 0) {
            return;
        }
        appState.municipalitiesWithoutMarker = appState.municipalitiesWithoutMarker.filter(function (municipalityName) {
            return !chunk.has(municipalityName);
        });
        chunk.forEach(addMunicipalityMarker);
        updateCoatsOfArms();
        if (names.length > chunk.size) {
            appState.isAddingMunicipalityMarkers = true;
            globalThis.setTimeout(function () {
                appState.isAddingMunicipalityMarkers = false;
                addMunicipalityMarkersInView();
            }, 0);
        }
    }

    /**
     * Show the coat of arms on a marker of a municipality, province or water board, or the icon of its type when
     * zoomed out or when the image is not available (yet).
     * @param {!object} markerObject Item of appState.municipalityMarkers.
     * @returns {void}
     */
    function setMunicipalityMarkerImage(markerObject) {
        const container = markerObject.marker.content;
        const icon = container.getElementsByTagName("img")[0];
        const isLoaded = markerObject.coatOfArms !== null && markerObject.coatOfArms.naturalWidth > 0;
        const isCoatOfArms = isLoaded && appState.map.getZoom() >= COAT_OF_ARMS_MIN_ZOOM;
        if (container.classList.contains("coatOfArms") === isCoatOfArms) {
            return;
        }
        container.classList.toggle("coatOfArms", isCoatOfArms);
        container.classList.toggle("coatOfArms-" + getLocationType(markerObject.municipalityName), isCoatOfArms);
        icon.src = isCoatOfArms ? markerObject.coatOfArms.src : markerObject.iconUrl;
    }

    /**
     * Get the link to the coat of arms of a municipality, province or water board.
     * @param {string} municipalityName Key in locations.json.
     * @returns {string} Link to the image.
     */
    function getCoatOfArmsUrl(municipalityName) {
        return cdnHost + "/img/wapens/" + appState.municipalities[municipalityName].code.toLowerCase() + ".webp";
    }

    /**
     * Load the coats of arms of the markers in view, each one only once. Nothing is loaded when zoomed out.
     * @returns {void}
     */
    function updateCoatsOfArms() {
        const isInView = getViewFilter(COAT_OF_ARMS_VIEW_MARGIN);
        if (isInView === null) {
            return;
        }
        const isZoomedIn = appState.map.getZoom() >= COAT_OF_ARMS_MIN_ZOOM;
        appState.municipalityMarkers.forEach(function (markerObject) {
            if (isZoomedIn && markerObject.coatOfArms === null && markerObject.marker.map !== null && isInView(markerObject.municipalityName)) {
                const image = new Image();
                image.crossOrigin = "anonymous"; // The same as the icon of the marker, to load the file only once
                image.addEventListener("load", function () {
                    setMunicipalityMarkerImage(markerObject);
                });
                image.src = getCoatOfArmsUrl(markerObject.municipalityName);
                markerObject.coatOfArms = image;
            }
            setMunicipalityMarkerImage(markerObject);
        });
    }

    /**
     * Show or hide a marker. This replaces the setVisibility function of the legacy marker element.
     * @param {!object} marker Marker object.
     * @param {boolean} isVisible Set visibility.
     * @returns {void}
     */
    function setMarkerVisibility(marker, isVisible) {
        marker.map = isVisible ? appState.map : null;
    }

    /**
     * Reset time filter. This is done when the zoom level is changed, or when a different combo box option is selected.
     * @returns {void}
     */
    function updatePeriodFilter() {
        const periodFilter = getPeriodFilter();
        if (periodFilter.isHistory) {
            console.log("Loading historical data of period " + periodFilter.periodToShow);
            loadHistory(periodFilter.period);
        } else {
            console.log("Filtering period to " + periodFilter.periodToShow);
            if (appState.isHistoryActive) {
                appState.isHistoryActive = false;
                if (appState.isFullyLoaded) {
                    clearMarkers(appState.activeMunicipality);
                    // Restore the backup
                    setPublications([].concat(appState.publicationsArrayBackup));
                    console.log("Backup restored");
                    addMarkers(1, false);
                } else {
                    loadData(false);
                }
            }
            appState.markersArray.forEach(function (markerObject) {
                setMarkerVisibility(markerObject.marker, isMarkerVisible(markerObject.age, periodFilter.periodToShow));
            });
        }
        updateUrlForPeriod(periodFilter.period);
        updateSiteInfo();
    }

    /**
     * Add the period parameter to the URL, so the view can be shared.
     * @param {string} period Selected period.
     * @returns {void}
     */
    function updateUrlForPeriod(period) {
        if (globalThis.URLSearchParams) {
            const urlSearchParams = new globalThis.URLSearchParams(globalThis.location.search);
            urlSearchParams.set("period", period);
            console.log("Updated URL for period " + period);
            globalThis.history.replaceState(null, "", globalThis.location.pathname + "?" + urlSearchParams.toString());
        }
    }

    /**
     * Add or remove the publication (pub) parameter to the URL, so the deep
     * link to a single info-window can be shared.
     * @param {?string} licenseId License id, or null/false to remove the parameter.
     * @returns {void}
     */
    function updateUrlForPublication(licenseId) {
        if (!globalThis.URLSearchParams) {
            return;
        }
        const urlSearchParams = new globalThis.URLSearchParams(globalThis.location.search);
        if (licenseId) {
            if (urlSearchParams.get("pub") === licenseId) {
                return; // No change needed
            }
            urlSearchParams.set("pub", licenseId);
        } else {
            if (!urlSearchParams.has("pub")) {
                return;
            }
            urlSearchParams.delete("pub");
        }
        const search = urlSearchParams.toString();
        globalThis.history.replaceState(null, "", globalThis.location.pathname + (search ? "?" + search : ""));
    }

    /**
     * Add municipality and other parameters to the URL, so the view can be shared.
     * @param {number|string} zoom Zoom level.
     * @param {!object} center Coordinate of center of map.
     * @returns {void}
     */
    function updateUrlForLocation(zoom, center) {
        /**
         * Remove trailing zeros from a number represented as a string.
         * @param {string} value String representation of a number.
         * @returns {string} Value without trailing zeros.
         */
        function removeTrailingZeros(value) {
            if (!value.includes(".")) {
                return value; // Prevent removing zeros from integers
            }
            while (value.endsWith("0")) {
                value = value.slice(0, -1);
            }
            if (value.endsWith(".")) {
                value = value.slice(0, -1);
            }
            return value;
        }

        // Add to URL: /?in=Alkmaar&zoom=15.76&center=52.4366,4.8441
        // Round zoom and center to have an accurate, but short URL
        const zoomDecimals = 2;
        const centerDecimals = 5;
        if (globalThis.URLSearchParams) {
            const urlSearchParams = new globalThis.URLSearchParams(globalThis.location.search);
            urlSearchParams.set("in", appState.activeMunicipality);
            // This only works with isFractionalZoomEnabled set to true in the map options
            urlSearchParams.set("zoom", removeTrailingZeros(zoom.toFixed(zoomDecimals)));
            // https://developers.google.com/maps/documentation/javascript/reference/coordinates#LatLng.toUrlValue
            urlSearchParams.set("center", center.toUrlValue(centerDecimals));
            globalThis.history.replaceState(null, "", globalThis.location.pathname + "?" + urlSearchParams.toString());
        }
        document.title = "Bekendmakingen " + appState.activeMunicipality;
        updateCanonicalUrl();
        updateFavicon();
        updateSiteInfo();
        // Update the meta tags for the preview on social media:
        const ogTitle = document.querySelector('meta[property="og:title"]');
        if (ogTitle) {
            ogTitle.setAttribute("content", document.title);
        }
        const twitterTitle = document.querySelector('meta[name="twitter:title"]');
        if (twitterTitle) {
            twitterTitle.setAttribute("content", document.title);
        }
    }

    /**
     * Use the coat of arms of the active municipality, province or water board as favicon. The favicon of the
     * site returns when the image is not available.
     * @returns {void}
     */
    function updateFavicon() {
        const favicon = document.querySelector('link[rel~="icon"]');
        const municipalityName = appState.activeMunicipality;
        if (favicon === null || appState.faviconMunicipality === municipalityName) {
            return;
        }
        appState.faviconMunicipality = municipalityName;
        const image = new Image();
        image.crossOrigin = "anonymous"; // Otherwise the canvas cannot be read
        image.addEventListener("load", function () {
            if (appState.faviconMunicipality !== municipalityName) {
                return; // Another municipality was opened in the meantime
            }
            // A favicon is square and the images are not. PNG, because not every browser shows a WebP favicon:
            const canvas = document.createElement("canvas");
            canvas.width = FAVICON_SIZE;
            canvas.height = FAVICON_SIZE;
            const scale = FAVICON_SIZE / Math.max(image.naturalWidth, image.naturalHeight);
            const width = image.naturalWidth * scale;
            const height = image.naturalHeight * scale;
            canvas.getContext("2d").drawImage(image, (FAVICON_SIZE - width) / 2, (FAVICON_SIZE - height) / 2, width, height);
            favicon.type = "image/png";
            favicon.href = canvas.toDataURL("image/png");
        });
        image.addEventListener("error", function () {
            if (appState.faviconMunicipality === municipalityName) {
                favicon.type = "image/x-icon";
                favicon.href = "favicon.ico";
            }
        });
        image.src = getCoatOfArmsUrl(municipalityName);
    }

    /**
     * Point search engines to one URL per municipality, without zoom, center, period or pub.
     * The host and path are those of the current page, because the site is served on several
     * hosts (bouwmelding.nl, GitHub Pages under /bekendmakingen/). On bouwmelding.nl the URL
     * matches the one in sitemap.xml (see scripts/generate-sitemap.mjs).
     * @returns {void}
     */
    function updateCanonicalUrl() {
        // Drop a trailing "index.html", so /index.html and / share one canonical URL:
        const siteUrl = globalThis.location.origin + globalThis.location.pathname.replace(/index\.html$/, "");
        if (!globalThis.URLSearchParams) {
            return;
        }
        let canonical = document.querySelector('link[rel="canonical"]');
        if (!canonical) {
            canonical = document.createElement("link");
            canonical.setAttribute("rel", "canonical");
            document.head.appendChild(canonical);
        }
        canonical.setAttribute(
            "href",
            appState.isOpenedWithoutMunicipality ? siteUrl : (
                siteUrl + "?" + new globalThis.URLSearchParams({ "in": appState.activeMunicipality }).toString()
            )
        );
    }

    /**
     * Calculate the distance between two points, using the haversine formula.
     * @param {!object} from Coordinate 1.
     * @param {!object} to Coordinate 2.
     * @returns {number} Distance in meters.
     */
    function computeDistanceBetween(from, to) {
        // Source: http://www.movable-type.co.uk/scripts/latlong.html
        // Maps API covers this function as well:
        // https://developers.google.com/maps/documentation/javascript/reference/geometry#spherical.computeDistanceBetween
        const radius = 6371e3; // metres
        const a1 = (from.lat * Math.PI) / 180; // φ1: φ, λ in radians
        const a2 = (to.lat * Math.PI) / 180; // φ2
        const latDelta = ((to.lat - from.lat) * Math.PI) / 180; // Δφ
        const lngDelta = ((to.lng - from.lng) * Math.PI) / 180; // Δλ
        const a = Math.sin(latDelta / 2) * Math.sin(latDelta / 2) + Math.cos(a1) * Math.cos(a2) * Math.sin(lngDelta / 2) * Math.sin(lngDelta / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return radius * c; // Distance in meters
    }

    /**
     * Get the names of the municipalities, the closest one first. This is the distance to the center of the municipality.
     * @param {!object} position Position with "lat" and "lng".
     * @returns {!Array<string>} Municipality names.
     */
    function getMunicipalitiesByDistance(position) {
        const distances = Object.keys(appState.municipalities)
            .filter(function (name) {
                return getLocationType(name) === "gemeente";
            })
            .map(function (name) {
                return [name, computeDistanceBetween(position, appState.municipalities[name].center)];
            });
        distances.sort(function (first, second) {
            return first[1] - second[1];
        });
        return distances.map(function (item) {
            return item[0];
        });
    }

    /**
     * Activate the municipality with its center closest to a position.
     * @param {!object} position Position with "lat" and "lng".
     * @returns {void}
     */
    function activateClosestMunicipality(position) {
        appState.activeMunicipality = getMunicipalitiesByDistance(position)[0];
        console.log("Closest municipality: " + appState.activeMunicipality);
    }

    /**
     * Find the municipality of a position, by the boundaries. The closest center often belongs to a neighbour: this is the case
     * for a quarter of the country.
     * @param {!object} position Position with "lat" and "lng".
     * @returns {!Promise<?string>} Municipality name, or null outside the Netherlands.
     */
    function getMunicipalityAtPosition(position) {
        const maxCandidates = 20; // The right one was at most the 17th closest, in a sample of the whole country
        const names = getMunicipalitiesByDistance(position).slice(0, maxCandidates);
        return Promise.all(names.map(loadBoundary)).then(function (boundaries) {
            const index = boundaries.findIndex(function (boundary) {
                return boundary !== null && isInsideArea(boundary, position.lat, position.lng);
            });
            if (index >= 0) {
                return names[index];
            }
            // Without all boundaries the closest one is the best guess
            return boundaries.includes(null) ? names[0] : null;
        });
    }

    /**
     * Determine if the municipality is part of the URL.
     * @returns {boolean} Is the municipality part of the URL?
     */
    function isLocationInUrl() {
        if (globalThis.URLSearchParams) {
            const urlSearchParams = new globalThis.URLSearchParams(globalThis.location.search);
            return getMunicipalityFromUrl(urlSearchParams.get("in")) !== false;
        }
        return false;
    }

    /**
     * Try to find the municipality of the visitor, by using an IP geolocation API. This is used when the visitor did not allow the site to use the device position before.
     * The map opens in every case. Without a usable answer it shows the default municipality.
     * @returns {void}
     */
    function getLocationByIp() {
        const url = "https://bouwmelding.nl/proxy-server/location.php";
        const maxWaitMilliseconds = 3000;
        const abortController = new AbortController();
        const timeoutId = globalThis.setTimeout(function () {
            abortController.abort();
        }, maxWaitMilliseconds);
        console.debug("Retrieving " + url + "..");
        fetch(url, {
            "method": "GET",
            "signal": abortController.signal
        })
            .then(function (response) {
                if (!response.ok) {
                    throw new Error("Location request failed with status " + response.status);
                }
                return response.json();
            })
            .then(function (responseJson) {
                if (appState.municipalities[responseJson.city] !== undefined) {
                    // Name of the city is the same as the municipality.
                    console.log("Client location in municipality " + responseJson.city);
                    appState.activeMunicipality = responseJson.city;
                } else if (Number.isFinite(responseJson.lat) && Number.isFinite(responseJson.lng)) {
                    // Try to locate the closest municipality:
                    activateClosestMunicipality({
                        "lat": responseJson.lat,
                        "lng": responseJson.lng
                    });
                } else {
                    // The answer is {} for a visitor outside the Netherlands.
                    console.log("Client location unknown.");
                }
            })
            .catch(function (error) {
                console.error(error);
            })
            .then(function () {
                globalThis.clearTimeout(timeoutId);
                internalInitMap();
            });
    }

    /**
     * Get the position of the device. The browser asks for permission, when that is not given or denied before.
     * https://developer.mozilla.org/en-US/docs/Web/API/Geolocation_API
     * @returns {!Promise<!object>} Position with "lat" and "lng". Rejects when it is not available.
     */
    function getDevicePosition() {
        return new Promise(function (resolve, reject) {
            navigator.geolocation.getCurrentPosition(
                function (position) {
                    resolve({
                        "lat": position.coords.latitude,
                        "lng": position.coords.longitude
                    });
                },
                reject,
                { "maximumAge": 60000, "timeout": 8000 } // Milliseconds. The time to answer the question of the browser doesn't count.
            );
        });
    }

    /**
     * Is the site allowed to use the device position, without asking the visitor?
     * @returns {!Promise<boolean>} True when permission was given before.
     */
    function isDevicePositionAllowed() {
        if (!navigator.geolocation || !navigator.permissions) {
            return Promise.resolve(false);
        }
        return navigator.permissions
            .query({ "name": "geolocation" })
            .then(function (permission) {
                return permission.state === "granted";
            })
            .catch(function () {
                return false;
            });
    }

    /**
     * Open the municipality of the visitor. This uses the device position when that was allowed before, and the IP address otherwise.
     * Opening the map never asks for permission, only the button "Mijn locatie" does.
     * @returns {void}
     */
    function getLocationAndLoadData() {
        if (isLocationInUrl()) {
            internalInitMap();
            return; // The location is explicitly requested. Don't adapt location based on visitors IP address.
        }
        isDevicePositionAllowed()
            .then(function (isAllowed) {
                if (!isAllowed) {
                    return false;
                }
                return getDevicePosition().then(function (position) {
                    return getMunicipalityAtPosition(position).then(function (name) {
                        if (name === null) {
                            activateClosestMunicipality(position);
                        } else {
                            appState.activeMunicipality = name;
                        }
                        return true;
                    });
                });
            })
            .catch(function (error) {
                console.log("Unable to retrieve device location: " + error.message);
                return false;
            })
            .then(function (isFound) {
                if (isFound) {
                    internalInitMap();
                } else {
                    getLocationByIp();
                }
            });
    }

    /**
     * Move the map to the visitor and open the municipality there. This is done with the button "Mijn locatie".
     * @returns {!Promise<void>} Resolves when the map is moved, or when a message is shown.
     */
    function showDeviceLocation() {
        return getDevicePosition()
            .then(function (position) {
                return getMunicipalityAtPosition(position).then(function (name) {
                    if (name === null) {
                        showToast("Uw locatie ligt niet in een Nederlandse gemeente");
                        return;
                    }
                    if (name !== appState.activeMunicipality) {
                        document.getElementById("idCbxMunicipality").value = name;
                        loadData(true);
                    }
                    appState.map.setZoom(Math.max(appState.map.getZoom(), getInitialZoomLevel(name)));
                    appState.map.setCenter(position);
                });
            })
            .catch(function (error) {
                console.log("Unable to retrieve device location: " + error.message);
                showToast("Uw locatie is niet beschikbaar");
            });
    }

    /**
     * Prefix a number with a zero when it has one digit.
     * @param {number} n The one or two digit number representing day or month.
     * @returns {string} The formatted number.
     */
    function addLeadingZero(n) {
        return n > 9 ? String(n) : "0" + n;
    }

    /**
     * Format a date as "YYYY-MM-DD", in local time.
     * @param {!Date} date Date to format.
     * @returns {string} The formatted date.
     */
    function formatDate(date) {
        return date.getFullYear() + "-" + addLeadingZero(date.getMonth() + 1) + "-" + addLeadingZero(date.getDate());
    }

    /**
     * Format a date as "YYYY-MM", in local time.
     * @param {!Date} date Date to format.
     * @returns {string} The formatted month.
     */
    function formatMonth(date) {
        return date.getFullYear() + "-" + addLeadingZero(date.getMonth() + 1);
    }

    /**
     * Key identifying one publication in the duplicate index.
     *
     * The URL is the natural key, but not every publication has one: the SRU
     * record may lack a preferredUrl and the history files store "" in that
     * case. Keying those on "" would make them all look like the same
     * publication, so only the first one would ever be shown. They fall back to
     * a composite key instead.
     *
     * The date is compared as a local calendar date, not as a timestamp,
     * because the two sources produce a different time for the same day: the
     * history files hold UTC midnight while getDate() rounds down to local
     * midnight. Both refer to the same instant before rounding, so the local
     * calendar date matches in every time zone.
     * @param {!object} publication Publication to describe.
     * @returns {string} Key for appState.loadedUrlDocs.
     */
    function getPublicationKey(publication) {
        if (publication.urlDoc) {
            return publication.urlDoc;
        }
        // No URL can start with "!", so a composite key cannot collide with one.
        return "!" + formatDate(publication.date) + "|" + publication.title + "|" + publication.description;
    }

    /**
     * Replace the loaded publications and rebuild the index used to skip duplicates.
     * @param {!Array<!object>} publications Publications to show.
     * @returns {void}
     */
    function setPublications(publications) {
        appState.publicationsArray = publications;
        appState.loadedUrlDocs = new Set();
        appState.zIndexOriginTime = null;
        publications.forEach(function (publication) {
            appState.loadedUrlDocs.add(getPublicationKey(publication));
        });
    }

    /**
     * Append a publication, unless it is already loaded. The live request
     * deliberately overlaps the last day covered by the history files, so
     * duplicates are expected rather than exceptional.
     * @param {!object} publication Publication to append.
     * @returns {boolean} True when the publication was added.
     */
    function appendPublication(publication) {
        const key = getPublicationKey(publication);
        if (appState.loadedUrlDocs.has(key)) {
            return false;
        }
        appState.loadedUrlDocs.add(key);
        appState.publicationsArray.push(publication);
        return true;
    }

    /**
     * Determine the period to show, and which history files cover it.
     *
     * The history files are static JSON and load far faster than the SRU API,
     * so they are fetched first. The live request afterwards only has to cover
     * the days that are not in those files yet, which is usually a handful.
     * @returns {void}
     */
    function determineRequestPeriod() {
        const startDate = new Date();
        startDate.setDate(startDate.getDate() - appState.recentDays);
        startDate.setHours(0, 0, 0, 0);
        appState.requestPeriod.startDate = startDate;
        appState.requestPeriod.startDateString = formatDate(startDate);
        // Every month the period touches, oldest first. Early in a month the
        // recent window reaches back into the month before the previous
        // one, so this can be three files.
        appState.requestPeriod.historyFiles = [];
        const firstOfCurrentMonth = new Date();
        firstOfCurrentMonth.setDate(1);
        firstOfCurrentMonth.setHours(0, 0, 0, 0);
        const cursor = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
        while (cursor <= firstOfCurrentMonth) {
            appState.requestPeriod.historyFiles.push(formatMonth(cursor));
            cursor.setMonth(cursor.getMonth() + 1);
        }
        console.log("Period starts at " + appState.requestPeriod.startDateString);
        console.log("History files covering that period: " + appState.requestPeriod.historyFiles.join(", "));
    }

    /**
     * Find out if the page is dark. It follows the browser, but only on a page that supports it: map.css has the same
     * condition.
     * @returns {boolean} True for the dark theme.
     */
    function isDarkTheme() {
        return document.querySelector('meta[name="color-scheme"]') !== null && globalThis.matchMedia("(prefers-color-scheme: dark)").matches;
    }

    /**
     * Setup map.
     * @returns {void}
     */
    function internalInitMap() {
        /**
         * Close the shared info window.
         * @returns {void}
         */
        function closeInfoWindow() {
            appState.infoWindow.close(); // https://developers.google.com/maps/documentation/javascript/reference/info-window#InfoWindow.close
            appState.openedPublicationLicenseId = null;
            updateUrlForPublication(null);
        }

        const containerElm = document.getElementById("map");
        const mapSettings = getInitialMapSettings();
        const isDark = isDarkTheme();
        appState.loadingIndicator.id = "idLoadingIndicator";
        appState.loadingIndicator.alt = "";
        // Part of the code, so it shows at once and needs no download. Redrawn after the loader of ConnectedWizard,
        // CC BY-SA 4.0 <https://creativecommons.org/licenses/by-sa/4.0>, via Wikimedia Commons
        appState.loadingIndicator.src =
            "data:image/svg+xml," +
            encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 208 208" fill="#4b4b4b">' +
                    '<path d="M104 5a99 99 0 1 1-99 99" fill="none" stroke="#4b4b4b" stroke-width="2.5">' +
                    '<animateTransform attributeName="transform" type="rotate" from="0 104 104" to="360 104 104" dur=".8s" repeatCount="indefinite"/></path>' +
                    '<text x="104" y="112" font-family="Futura,Century Gothic,sans-serif" font-size="24" text-anchor="middle" textLength="104">LOADING</text></svg>'
            );
        // https://developers.google.com/maps/documentation/javascript/reference/info-window#InfoWindowOptions
        appState.infoWindow = new google.maps.InfoWindow();
        // When the user closes the info-window via the built-in [x], drop the
        // ?pub= parameter from the URL.
        appState.infoWindow.addListener("closeclick", function () {
            appState.openedPublicationLicenseId = null;
            updateUrlForPublication(null);
        });
        // https://developers.google.com/maps/documentation/javascript/overview#MapOptions
        appState.map = new google.maps.Map(containerElm, {
            "backgroundColor": isDark ? "#17263C" : "#9CC0F9", // Also in map.css. https://developers.google.com/maps/documentation/javascript/reference/map#MapOptions.backgroundColor
            // Google Maps can't change this later: after switching the theme of the browser, the map follows when reloading.
            "colorScheme": isDark ? google.maps.ColorScheme.DARK : google.maps.ColorScheme.LIGHT, // https://developers.google.com/maps/documentation/javascript/mapcolorscheme
            "clickableIcons": false, // https://developers.google.com/maps/documentation/javascript/reference/map#MapOptions.clickableIcons
            "center": new google.maps.LatLng(mapSettings.center.lat, mapSettings.center.lng),
            "mapTypeId": google.maps.MapTypeId.ROADMAP, // https://developers.google.com/maps/documentation/javascript/reference/map#MapTypeId
            "gestureHandling": "greedy", // When scrolling, keep scrolling
            "zoom": mapSettings.zoomLevel,
            "isFractionalZoomEnabled": true, // https://developers.google.com/maps/documentation/javascript/reference/map#MapOptions.isFractionalZoomEnabled
            // If VECTOR, the map freezes sometimes when a lot of markers are added. RASTER seems more stable.
            "renderingType": google.maps.RenderingType.RASTER, // https://developers.google.com/maps/documentation/javascript/map-rendering-type#rendering-type
            "mapId": "9913fa533c4bf328"
        });
        determineRequestPeriod();
        createMapsControls();
        appState.municipalitiesWithoutMarker = Object.keys(appState.municipalities);
        // Maps events: https://developers.google.com/maps/documentation/javascript/events
        appState.map.addListener("dragend", closeInfoWindow);
        appState.map.addListener("click", closeInfoWindow);
        // Mark a short window during which any zoom_changed event is
        // attributed to a user gesture. Programmatic zoom changes (initial
        // load, panTo, etc.) happen outside this window and therefore do not
        // trigger the period auto-shrink below.
        const markUserZooming = function () {
            appState.isUserZooming = true;
            if (appState.userZoomingTimeout !== null) {
                globalThis.clearTimeout(appState.userZoomingTimeout);
            }
            appState.userZoomingTimeout = globalThis.setTimeout(function () {
                appState.isUserZooming = false;
                appState.userZoomingTimeout = null;
            }, 750);
        };
        containerElm.addEventListener("wheel", markUserZooming, { "passive": true });
        (document.getElementById("siteBar") ?? document.getElementById("siteInfo"))?.addEventListener("wheel", forwardPinchToMap, {
            "passive": false
        });
        containerElm.addEventListener("pointerdown", markUserZooming);
        containerElm.addEventListener("dblclick", markUserZooming);
        containerElm.addEventListener("keydown", function (event) {
            // Arrow keys, +, -, PageUp/PageDown all manipulate the map.
            if (
                event.key === "+" ||
                event.key === "-" ||
                event.key === "=" ||
                event.key?.startsWith("Arrow") ||
                event.key === "PageUp" ||
                event.key === "PageDown"
            ) {
                markUserZooming();
            }
        });
        appState.map.addListener("zoom_changed", function () {
            // Add to URL: /?zoom=15.81&center=52.43660,4.84418
            const periodFilter = getPeriodFilter();
            const zoom = appState.map.getZoom();
            // Only auto-shrink on user-initiated zoom, not on programmatic
            // zooms (initial load, panTo for permalink, etc.). This keeps
            // ?period=…&pub=… working from a shared link.
            if (!periodFilter.isHistory && appState.isUserZooming && periodFilter.elm !== null) {
                // The limits are for a municipality; a province or water board starts zoomed out further.
                const zoomOffset = appState.initialZoomLevel - getInitialZoomLevel(appState.activeMunicipality);
                const period = getPeriodForZoom(zoom + zoomOffset, periodFilter.period);
                if (period) {
                    periodFilter.elm.value = period.key;
                    updatePeriodFilter();
                    showToast(period.zoomMessage || "Periode verkleind naar: " + period.val);
                }
            }
            closeInfoWindow();
        });
        appState.map.addListener("idle", function () {
            // Time to display other markers..
            const bounds = appState.map.getBounds();
            const periodFilter = getPeriodFilter();
            let delayedMarker;
            let i = appState.delayedMarkersArray.length;
            while (i > 0) {
                i = i - 1;
                delayedMarker = appState.delayedMarkersArray[i];
                if (bounds.contains(delayedMarker.position)) {
                    addMarker(delayedMarker.publication, periodFilter.periodToShow, delayedMarker.position);
                    appState.delayedMarkersArray.splice(i, 1);
                }
            }
            updateCoatsOfArms();
            addMunicipalityMarkersInView();
            updateUrlForLocation(appState.map.getZoom(), appState.map.getCenter());
            console.log("Remaining items to add to the map: " + appState.delayedMarkersArray.length);
            // After delayed markers became real markers, retry deep-link.
            tryOpenPublicationFromUrl();
        });
        initSearch();
        document.getElementById("siteInfoClose")?.addEventListener("click", hideSiteInfo);
        loadData(true);
        loadAdSense();
        console.log("Using Maps version " + google.maps.version); // https://developers.google.com/maps/documentation/javascript/releases
        console.log("Map renderingType " + appState.map.renderingType);
    }

    /**
     * Scroll map to a certain coordinate (center of municipality). This is done when the municipality is changed.
     * @param {string} municipality Municipality to center.
     * @returns {void}
     */
    function navigateTo(municipality) {
        const center = appState.municipalities[municipality].center;
        appState.map.setZoom(getInitialZoomLevel(municipality));
        appState.map.setCenter(new google.maps.LatLng(center.lat, center.lng));
    }

    /**
     * Convert license URL to API endpoint.
     * URL: https://zoek.officielebekendmakingen.nl/gmb-2022-425209.html
     * Endpoint: https://repository.overheid.nl/frbr/officielepublicaties/gmb/2022/gmb-2022-425209/1/xml/gmb-2022-425209.xml
     * @param {string} urlDoc URL of publication.
     * @returns {string} API endpoint.
     */
    function getUrlApi(urlDoc) {
        const licenseId = getLicenseIdFromUrl(urlDoc);
        if (licenseId === false) {
            return "UNAVAILABLE";
        }
        const licenseIdArray = licenseId.split("-");
        // Options: prb-2023-962
        //          gmb-2023-56454
        //          wsb-2023-801
        //          stcrt-2023-128
        return (
            "https://repository.overheid.nl/frbr/officielepublicaties/" +
            licenseIdArray[0] +
            "/" +
            licenseIdArray[1] +
            "/" +
            licenseId +
            "/1/xml/" +
            licenseId +
            ".xml"
        );
    }

    /**
     * Convert a single raw SRU record into a publication object.
     * @param {!object} inputRecord Raw SRU record.
     * @returns {?object} Publication, or null when the record is unusable.
     */
    function createPublication(inputRecord) {
        /**
         * Determine the publication type from the record's metadata.
         * Prefers the fine-grained tpmeta.activiteit when present, falls back to the generic owmskern.type, and finally to "onbekend".
         * @param {!object} meta originalData.meta object.
         * @returns {string} Type slug (e.g. "bouwen", "kappen").
         */
        function getType(meta) {
            // Use typeVerkeersbesluit for more specific verkeersbesluit classification:
            if (meta.hasOwnProperty("tpmeta") && meta.tpmeta.hasOwnProperty("typeVerkeersbesluit")) {
                let tvb = meta.tpmeta.typeVerkeersbesluit;
                if (Array.isArray(tvb)) {
                    tvb = tvb[0];
                }
                const tvbValue = typeof tvb === "object" && tvb.hasOwnProperty("$") ? tvb.$ : tvb;
                switch (tvbValue) {
                    case "aanwijzen parkeerplaats voor het opladen van elektrische voertuigen":
                        return "laadpaal";
                    case "tijdelijke verkeersmaatregel van kortere duur dan 4 maanden":
                    case "tijdelijke verkeersmaatregel van langere duur dan 4 maanden":
                    case "regelmatig terugkerende tijdelijke verkeersmaatregel":
                        return "tvm";
                    case "plaatsing of verwijdering van verkeerstekens":
                    case "aanbrengen van voorzieningen ter regeling van het verkeer (fysieke maatregel)":
                    case "maatregel(en) tot wijziging van de inrichting van de weg":
                        return "verkeersbesluit";
                    default:
                        console.error("Unexpected typeVerkeersbesluit: '" + tvbValue + "' " + JSON.stringify(meta, null, 4));
                }
            }

            if (meta.hasOwnProperty("tpmeta") && meta.tpmeta.hasOwnProperty("activiteit")) {
                if (Array.isArray(meta.tpmeta.activiteit)) {
                    // Select the first one..
                    meta.tpmeta.activiteit = meta.tpmeta.activiteit[0];
                }
                switch (meta.tpmeta.activiteit.$) {
                    case "bouwen":
                    case "slopen":
                    case "uitweg en inrit":
                    case "kappen":
                    case "milieu":
                    case "natuur":
                    case "reclame":
                    case "brandveilig gebruik":
                    case "ruimtelijke ordening":
                        return meta.tpmeta.activiteit.$;
                    default:
                        console.error("Unexpected activiteit: '" + meta.tpmeta.activiteit.$ + "' " + JSON.stringify(meta, null, 4));
                }
            }

            if (meta.hasOwnProperty("owmskern") && meta.owmskern.hasOwnProperty("type")) {
                const t = Array.isArray(meta.owmskern.type) ? meta.owmskern.type[0].$.trim() : meta.owmskern.type.$.trim();
                return t.toLowerCase();
            }
            console.warn("Type fallback to 'onbekend' because no better available: " + JSON.stringify(meta, null, 4));
            return "onbekend";
        }

        /**
         * Determine the publication date from the record's metadata.
         * Rounds to midnight so all publications from a single day share an identical Date value. Falls back to today when the field is missing.
         * @param {!object} meta originalData.meta object.
         * @returns {!Date} Midnight-aligned publication date.
         */
        function getDate(meta) {
            /**
             * Remove the time component from a Date object, setting it to midnight.
             * @param {Date} date Date to strip the time component from.
             * @returns {Date} Date object with time set to midnight.
             */
            function removeTimeFromDate(date) {
                date.setHours(0, 0, 0, 0);
                return date;
            }

            if (meta.hasOwnProperty("owmsmantel") && meta.owmsmantel.hasOwnProperty("available")) {
                return removeTimeFromDate(new Date(meta.owmsmantel.available));
            }
            if (meta.hasOwnProperty("tpmeta") && meta.tpmeta.hasOwnProperty("datumTijdstipWijzigingWork")) {
                return removeTimeFromDate(new Date(meta.tpmeta.datumTijdstipWijzigingWork));
            }
            // Return today as fallback:
            const today = new Date();
            console.warn("Date fallback to today because no better available: " + JSON.stringify(meta, null, 4));
            return removeTimeFromDate(today);
        }

        /**
         * Determine the human-readable title. Prefers owmskern.title, falls back to owmsmantel.abstract, and finally to the type slug when neither is a usable string.
         * @param {!object} meta originalData.meta object.
         * @param {string} type Type slug to use as last-resort fallback.
         * @returns {string} Publication title.
         */
        function getTitle(meta, type) {
            if (meta.hasOwnProperty("owmskern") && meta.owmskern.hasOwnProperty("title") && typeof meta.owmskern.title === "string") {
                return meta.owmskern.title.trim();
            }
            if (meta.hasOwnProperty("owmsmantel") && meta.owmsmantel.hasOwnProperty("abstract") && typeof meta.owmsmantel.abstract === "string") {
                // Abstract can be a number in some cases (Enkhuizen, December 2024)
                return meta.owmsmantel.abstract.trim();
            }
            console.warn("Title fallback to " + type + " because no better available: " + JSON.stringify(meta, null, 4));
            return type;
        }

        /**
         * Determine the long-form description. Prefers owmsmantel.abstract, falls back to owmskern.title, and finally to "-" when neither is a usable string.
         * @param {!object} meta originalData.meta object.
         * @returns {string} Publication description.
         */
        function getDescription(meta) {
            if (meta.hasOwnProperty("owmsmantel") && meta.owmsmantel.hasOwnProperty("abstract") && typeof meta.owmsmantel.abstract === "string") {
                // Abstract can be a number in some cases (Enkhuizen, December 2024)
                return meta.owmsmantel.abstract.trim();
            }
            if (meta.hasOwnProperty("owmskern") && meta.owmskern.hasOwnProperty("title") && typeof meta.owmskern.title === "string") {
                return meta.owmskern.title.trim();
            }
            console.warn("Abstract fallback to '-' because no better available: " + JSON.stringify(meta, null, 4));
            return "-";
        }

        /**
         * Convert a legacy Rijksdriehoek (RD / EPSG:28992) coordinate pair to WGS84 lat/lng. Reference implementation from
         * https://thomasv.nl/2019/02/rijksdriehoek-coordinates-to-wgs84/
         * @param {number} x RD easting in metres.
         * @param {number} y RD northing in metres.
         * @returns {!object} Object with numeric "lat" and "lng".
         */
        function convertRijksdriehoekToLatLng(x, y) {
            // The city "Amersfoort" is used as reference "Rijksdriehoek" coordinate.
            const referenceRdX = 155000;
            const referenceRdY = 463000;
            const dX = (x - referenceRdX) * Math.pow(10, -5);
            const dY = (y - referenceRdY) * Math.pow(10, -5);
            const sumN =
                3235.65389 * dY +
                -32.58297 * Math.pow(dX, 2) +
                -0.2475 * Math.pow(dY, 2) +
                -0.84978 * Math.pow(dX, 2) * dY +
                -0.0655 * Math.pow(dY, 3) +
                -0.01709 * Math.pow(dX, 2) * Math.pow(dY, 2) +
                -0.00738 * dX +
                0.0053 * Math.pow(dX, 4) +
                -0.00039 * Math.pow(dX, 2) * Math.pow(dY, 3) +
                0.00033 * Math.pow(dX, 4) * dY +
                -0.00012 * dX * dY;
            const sumE =
                5260.52916 * dX +
                105.94684 * dX * dY +
                2.45656 * dX * Math.pow(dY, 2) +
                -0.81885 * Math.pow(dX, 3) +
                0.05594 * dX * Math.pow(dY, 3) +
                -0.05607 * Math.pow(dX, 3) * dY +
                0.01199 * dY +
                -0.00256 * Math.pow(dX, 3) * Math.pow(dY, 2) +
                0.00128 * dX * Math.pow(dY, 4) +
                0.00022 * Math.pow(dY, 2) +
                -0.00022 * Math.pow(dX, 2) +
                0.00026 * Math.pow(dX, 5);
            // The city "Amersfoort" is used as reference "WGS84" coordinate.
            const referenceWgs84X = 52.15517;
            const referenceWgs84Y = 5.387206;
            const latitude = referenceWgs84X + sumN / 3600;
            const longitude = referenceWgs84Y + sumE / 3600;
            // Input
            // x = 122202
            // y = 487250
            //
            // Result
            // "52.372143838117, 4.90559760435224"
            return {
                "lat": latitude,
                "lng": longitude
            };
        }

        /**
         * Parse a gebiedsmarkering (area marker) in any of its historical formats (POINT / LINESTRING / POLYGON / legacy Rijksdriehoek) and append the resulting "lat lng" strings to the provided list.
         * @param {!Array<string>} list Mutable target list receiving "lat lng" coordinate strings.
         * @param {*} gebiedsmarkering Area marker structure from the SRU record; may be a string, object, or array of either.
         * @returns {void}
         */
        function processCoordinate(list, gebiedsmarkering) {
            /**
             * Append a "lat lng" coordinate to the outer list, skipping unusable coordinates and exact duplicates (common when the same point appears as both the first and last vertex of a closed polygon).
             * @param {string} coordinate "lat lng" coordinate string.
             * @returns {void}
             */
            function addCoordinateToList(coordinate) {
                if (createCoordinate(coordinate) === null) {
                    // Without this check the list is not empty, so the publication would not get its marker on the municipality center either.
                    return;
                }
                // Prevent duplicates:
                if (list.includes(coordinate)) {
                    console.debug("Coordinate already added: " + coordinate);
                } else {
                    list.push(coordinate);
                }
            }

            /**
             * Parse a LINESTRING gebiedsmarkering (or a comma-separated point fallback) and append each vertex to the coordinate list.
             * @param {string|!Array<string>} locatiegebied LINESTRING WKT or a single "lat,lng" point (legacy).
             * @returns {void}
             */
            function processLine(locatiegebied) {
                if (Array.isArray(locatiegebied)) {
                    locatiegebied.forEach(processLine);
                    return;
                }
                // LINESTRING(6.2351666 52.129457,6.2353781 52.129824,6.2369047 52.130226)
                // Extract coordinates from string.
                if (locatiegebied.startsWith("LINESTRING")) {
                    const coordinates = locatiegebied.replace("LINESTRING(", "").replace(")", "").split(",");
                    coordinates.forEach(function (coordinate) {
                        const latLng = coordinate.trim().split(" ");
                        if (latLng.length === 2) {
                            addCoordinateToList(latLng[1] + " " + latLng[0]);
                        } else {
                            console.error("Unable to convert line coordinate " + locatiegebied + " " + JSON.stringify(gebiedsmarkering, null, 4));
                        }
                    });
                } else {
                    // "52.087781,5.1068402"
                    console.log("Adding locatiegebied LINESTRING as point: " + locatiegebied);
                    addCoordinateToList(locatiegebied.replace(",", " "));
                }
            }

            /**
             * Parse a POLYGON gebiedsmarkering and append each vertex to the coordinate list.
             * @param {string|!Array<string>} locatiegebied POLYGON WKT or a legacy point/line encoding.
             * @returns {void}
             */
            function processPolygon(locatiegebied) {
                if (Array.isArray(locatiegebied)) {
                    locatiegebied.forEach(processPolygon);
                    return;
                }
                // Single-ring: POLYGON((4.6486927 51.821361,4.6486994 51.821359,...))
                // Multi-ring (donut/island): POLYGON((outer...),(inner1...),(inner2...))
                // We render every vertex regardless of which ring it belongs to, so flatten all rings by stripping every "(" and ")".
                if (locatiegebied.startsWith("POLYGON")) {
                    const coordinates = locatiegebied
                        .replace(/^POLYGON\s*/, "")
                        .replace(/[()]/g, "")
                        .split(",");
                    coordinates.forEach(function (coordinate) {
                        const latLng = coordinate.trim().split(" ");
                        if (latLng.length === 2) {
                            addCoordinateToList(latLng[1] + " " + latLng[0]);
                        } else {
                            console.error("Unable to convert polygon coordinate " + locatiegebied + " " + JSON.stringify(gebiedsmarkering, null, 4));
                        }
                    });
                } else if (locatiegebied.startsWith("LINESTRING")) {
                    console.log("Found LINESTRING in locatiegebied, calling processLine() for " + locatiegebied);
                    processLine(locatiegebied);
                } else if (locatiegebied.includes(" ")) {
                    // "51.976387,4.6128864 51.976192,4.6125665 51.976078,4.6127763 51.976124,4.6128507 51.976143,4.6128216 51.976276,4.6130733 51.976387,4.6128864"
                    locatiegebied.split(" ").forEach(function (coordinate) {
                        console.log("Adding split locatiegebied " + coordinate);
                        addCoordinateToList(coordinate.replace(",", " "));
                    });
                } else {
                    // "52.087781,5.1068402"
                    console.log("Adding locatiegebied " + locatiegebied);
                    addCoordinateToList(locatiegebied.replace(",", " "));
                }
            }

            /**
             * Parse a legacy Rijksdriehoek geometry (POINT or POLYGON in RD coordinates) and append the WGS84-converted vertices to the coordinate list.
             * @param {string} geometrie WKT in RD coordinates.
             * @returns {void}
             */
            function processPointLegacy(geometrie) {
                // Single-ring: POLYGON ((177456.11 361401.39, 177459.78 361374.02, ..., 177456.11 361401.39))
                // Multi-ring is also possible; flatten all rings by stripping every "(" and ")".
                if (geometrie.startsWith("POLYGON")) {
                    const coordinates = geometrie
                        .replace(/^POLYGON\s*/, "")
                        .replace(/[()]/g, "")
                        .split(",");
                    coordinates.forEach(function (coordinate) {
                        const latLngRijksdriehoek = coordinate.trim().split(/\s+/);
                        if (latLngRijksdriehoek.length === 2) {
                            const latLng = convertRijksdriehoekToLatLng(parseFloat(latLngRijksdriehoek[0]), parseFloat(latLngRijksdriehoek[1]));
                            addCoordinateToList(latLng.lat + " " + latLng.lng);
                            console.log("Converted " + geometrie + " to " + latLng.lat + " " + latLng.lng);
                        } else {
                            console.error(
                                "Unable to convert legacy point as polygon coordinate " + geometrie + " " + JSON.stringify(gebiedsmarkering, null, 4)
                            );
                        }
                    });
                } else {
                    // POINT(120097.26  488031.32), sometimes with one space, or a line break before the ")"
                    const coordinates = geometrie.replace("POINT", "").replace(/[()]/g, "").trim().split(/\s+/);
                    if (coordinates.length === 2) {
                        const latLng = convertRijksdriehoekToLatLng(parseFloat(coordinates[0]), parseFloat(coordinates[1]));
                        addCoordinateToList(latLng.lat + " " + latLng.lng);
                        console.log("Converted " + geometrie + " to " + latLng.lat + " " + latLng.lng);
                    } else {
                        console.error("Unable to convert legacy point " + geometrie);
                    }
                }
            }

            if (gebiedsmarkering.hasOwnProperty("Punt") && gebiedsmarkering.Punt.hasOwnProperty("locatiepunt")) {
                addCoordinateToList(gebiedsmarkering.Punt.locatiepunt); // "51.5153294378518 4.6993593555447"
            } else if (gebiedsmarkering.hasOwnProperty("Punt") && gebiedsmarkering.Punt.hasOwnProperty("geometrie")) {
                processPointLegacy(gebiedsmarkering.Punt.geometrie); // "POINT(120097.26  488031.32)"
            } else if (gebiedsmarkering.hasOwnProperty("Adres") && gebiedsmarkering.Adres.hasOwnProperty("locatiepunt")) {
                addCoordinateToList(gebiedsmarkering.Adres.locatiepunt); // "51.5153294378518 4.6993593555447"
            } else if (gebiedsmarkering.hasOwnProperty("Hectometerpaal") && gebiedsmarkering.Hectometerpaal.hasOwnProperty("locatiepunt")) {
                addCoordinateToList(gebiedsmarkering.Hectometerpaal.locatiepunt); // "51.9801054800726 6.00665240922127"
            } else if (gebiedsmarkering.hasOwnProperty("Vlak") && gebiedsmarkering.Vlak.hasOwnProperty("locatiegebied")) {
                // POLYGON((4.6486927 51.821361,4.6486994 51.821359,4.6490134 51.821248,4.6493861 51.82149,4.6493794 51.821528,4.6491439 51.821666,4.6490908 51.82163,4.6488611 51.821475,4.6486927 51.821361))
                processPolygon(gebiedsmarkering.Vlak.locatiegebied);
            } else if (gebiedsmarkering.hasOwnProperty("Perceel") && gebiedsmarkering.Perceel.hasOwnProperty("locatiegebied")) {
                processPolygon(gebiedsmarkering.Perceel.locatiegebied);
            } else if (gebiedsmarkering.hasOwnProperty("Buurt") && gebiedsmarkering.Buurt.hasOwnProperty("locatiegebied")) {
                processPolygon(gebiedsmarkering.Buurt.locatiegebied);
            } else if (gebiedsmarkering.hasOwnProperty("Wijk") && gebiedsmarkering.Wijk.hasOwnProperty("locatiegebied")) {
                processPolygon(gebiedsmarkering.Wijk.locatiegebied);
            } else if (gebiedsmarkering.hasOwnProperty("GeometrieRef") && gebiedsmarkering.GeometrieRef.hasOwnProperty("locatiegebied")) {
                processPolygon(gebiedsmarkering.GeometrieRef.locatiegebied);
            } else if (gebiedsmarkering.hasOwnProperty("Weg") && gebiedsmarkering.Weg.hasOwnProperty("locatiegebied")) {
                processLine(gebiedsmarkering.Weg.locatiegebied);
            } else if (gebiedsmarkering.hasOwnProperty("Lijn") && gebiedsmarkering.Lijn.hasOwnProperty("locatiegebied")) {
                processLine(gebiedsmarkering.Lijn.locatiegebied);
            } else if (
                gebiedsmarkering.hasOwnProperty("Gemeente") ||
                gebiedsmarkering.hasOwnProperty("Woonplaats") ||
                gebiedsmarkering.hasOwnProperty("Waterschap") ||
                gebiedsmarkering.hasOwnProperty("Provincie")
            ) {
                // Ignore this. For the town of a joint body, see isTownInMunicipality.
            } else {
                console.error("Format of gebiedsmarkering not supported: " + JSON.stringify(gebiedsmarkering, null, 4));
            }
        }

        /**
         * Get a point in a town. It is halfway the height of the town, in the middle of its widest part. The middle
         * of the entire outline can be outside the town: the one of Blaricum is in Eemnes. The import uses the same
         * point, see get_town_point in scripts/fetch_history.py.
         * @param {string} geometrie Outline as MULTIPOLYGON, in RD coordinates.
         * @returns {!object} Object with numeric "lat" and "lng", which are NaN when the outline is unusable.
         */
        function getTownPoint(geometrie) {
            const rings = (geometrie.match(/\([^()]+\)/g) ?? []).map(function (ring) {
                return ring
                    .slice(1, -1)
                    .split(",")
                    .map(function (position) {
                        return position.trim().split(/\s+/).map(Number);
                    });
            });
            const heights = rings.flat().map(function (position) {
                return position[1];
            });
            // Just beside the middle, to stay clear of the points of the outline.
            const height = (Math.min(...heights) + Math.max(...heights)) / 2 + 0.01;
            const crossings = [];
            rings.forEach(function (ring) {
                ring.slice(1).forEach(function (end, index) {
                    const start = ring[index];
                    if (start[1] > height !== end[1] > height) {
                        crossings.push(start[0] + ((end[0] - start[0]) * (height - start[1])) / (end[1] - start[1]));
                    }
                });
            });
            crossings.sort(function (a, b) {
                return a - b;
            });
            let west = NaN;
            let east = NaN;
            for (let i = 0; i + 1 < crossings.length; i += 2) {
                if (i === 0 || crossings[i + 1] - crossings[i] > east - west) {
                    west = crossings[i];
                    east = crossings[i + 1];
                }
            }
            return convertRijksdriehoekToLatLng((west + east) / 2, height);
        }

        /**
         * Determine whether a publication is about a town in the active municipality.
         * @param {!object} meta originalData.meta object.
         * @returns {boolean} False without a town, and for a province or water board, which has no boundary.
         */
        function isTownInMunicipality(meta) {
            if (appState.boundary === null) {
                return false;
            }
            return [meta.tpmeta?.gebiedsmarkering ?? []].flat().some(function (gebiedsmarkering) {
                const geometrie = gebiedsmarkering.Woonplaats?.geometrie;
                if (typeof geometrie !== "string") {
                    return false;
                }
                const { lat, lng } = getTownPoint(geometrie);
                return isInsideArea(appState.boundary, lat, lng);
            });
        }

        /**
         * Get the text of a field, which can be repeated.
         * @param {*} field Field, or a list of them.
         * @returns {string} Text of the first one.
         */
        function getText(field) {
            const value = [field].flat()[0];
            return String(value?.$ ?? value).trim();
        }

        /**
         * Determine whether the record was published by a joint body of governments or by one of the national bodies.
         * @param {!object} meta originalData.meta object.
         * @returns {boolean} True for a joint body and for a national body.
         */
        function isFromJointBody(meta) {
            return (
                getText(meta.tpmeta?.organisatietype).toLowerCase() === JOINT_BODY_TYPE ||
                NATIONAL_BODIES.hasOwnProperty(getText(meta.owmskern?.creator))
            );
        }

        /**
         * Determine which of the shown locations published the record. For a joint body that is the province.
         * @param {!object} meta originalData.meta object.
         * @returns {string} Key in locations.json.
         */
        function getSource(meta) {
            const locationType = isFromJointBody(meta) ? "provincie" : getText(meta.tpmeta?.organisatietype).toLowerCase();
            const creator = getText(meta.owmskern?.creator).toLowerCase();
            const candidates = appState.sources.filter(function (source) {
                return getLocationType(source) === locationType;
            });
            const match = candidates.find(function (source) {
                return (appState.municipalities[source].creators ?? []).some(function (name) {
                    return name.toLowerCase() === creator;
                });
            });
            return match ?? candidates[0] ?? appState.activeMunicipality;
        }

        try {
            const urlDoc =
                (
                    inputRecord.recordData.gzd.enrichedData.hasOwnProperty("preferredUrl") &&
                    typeof inputRecord.recordData.gzd.enrichedData.preferredUrl === "string"
                ) ?
                    inputRecord.recordData.gzd.enrichedData.preferredUrl.trim()
                :   "";

            const description = getDescription(inputRecord.recordData.gzd.originalData.meta);
            const type = getType(inputRecord.recordData.gzd.originalData.meta);
            const publication = {
                // Example: "2023-02-10"
                "date": getDate(inputRecord.recordData.gzd.originalData.meta),
                // Example: "https://zoek.officielebekendmakingen.nl/gmb-2023-59059.html"
                "urlDoc": urlDoc,
                // Example: "https://repository.overheid.nl/frbr/officielepublicaties/gmb/2023/gmb-2023-59059/1/xml/gmb-2023-59059.xml"
                "urlApi": getUrlApi(urlDoc),
                // Example "kapvergunning"
                "type": type,
                // Example: "Besluit apv vergunning Verleend Overtoom 10-H"
                "title": getTitle(inputRecord.recordData.gzd.originalData.meta, type),
                // Example: "TVM 2 vakken - Overtoom 10-12 13 februari 2023, Overtoom 10-H"
                "description": description
            };
            const responseDeadline = inputRecord.recordData.gzd.originalData.meta.tpmeta?.datumEindeReactietermijn;
            if (typeof responseDeadline === "string") {
                // Example: "2027-01-18". Not many permits have it.
                publication.responseDeadline = responseDeadline.trim();
            }
            publication.location = [];
            if (
                inputRecord.recordData.gzd.originalData.meta.hasOwnProperty("tpmeta") &&
                inputRecord.recordData.gzd.originalData.meta.tpmeta.hasOwnProperty("gebiedsmarkering")
            ) {
                // The array wrapper is omitted when there is only one.
                [inputRecord.recordData.gzd.originalData.meta.tpmeta.gebiedsmarkering].flat().forEach(function (gebiedsmarkering) {
                    try {
                        processCoordinate(publication.location, gebiedsmarkering);
                    } catch (error) {
                        // A malformed location must not discard the publication. Keep the usable locations.
                        console.error("Error processing gebiedsmarkering: " + JSON.stringify(gebiedsmarkering, null, 4) + " Error: " + error);
                    }
                });
            }
            publication.source = getSource(inputRecord.recordData.gzd.originalData.meta);
            if (isFromJointBody(inputRecord.recordData.gzd.originalData.meta)) {
                if (publication.location.length === 0 && isTownInMunicipality(inputRecord.recordData.gzd.originalData.meta)) {
                    // Only the town is known: in the center, like a publication of the municipality itself without a location.
                    const { center } = appState.municipalities[appState.activeMunicipality];
                    publication.location.push(center.lat + " " + center.lng);
                }
                // The import adds the same line to the history files, see add_body_name in scripts/fetch_history.py.
                const creator = getText(inputRecord.recordData.gzd.originalData.meta.owmskern?.creator);
                publication.description += "\nDit is een publicatie van " + (NATIONAL_BODIES[creator] ?? creator) + ".";
            }
            return publication;
        } catch (error) {
            console.error("Error processing publication: " + JSON.stringify(inputRecord, null, 4) + " Error: " + error);
            return null;
        }
    }

    /**
     * Parse API response.
     * @param {!object} responseJson JSON response.
     * @returns {boolean} True if records are found.
     */
    function addPublications(responseJson) {
        /**
         * Sort raw API records by modification date (newest first), with title
         * and URL as tiebreakers. Operates on the raw response so the cost is
         * bounded by the page size, not the growing publicationsArray. Don't
         * trust the API's claimed sort order.
         * @param {!object} a Raw record.
         * @param {!object} b Raw record.
         * @returns {number} Comparison result.
         */
        function sortRecords(a, b) {
            /**
             * Extract the modification-date string from a raw SRU record.
             * @param {!object} record Raw SRU record.
             * @returns {string} ISO-like timestamp string to compare. Empty string when the field is missing.
             */
            function getRawDate(record) {
                const meta = record.recordData.gzd.originalData.meta;
                if (meta.hasOwnProperty("owmsmantel") && meta.owmsmantel.hasOwnProperty("available")) {
                    return meta.owmsmantel.available; // ISO-ish string, lexicographically comparable
                }
                if (meta.hasOwnProperty("tpmeta") && meta.tpmeta.hasOwnProperty("datumTijdstipWijzigingWork")) {
                    return meta.tpmeta.datumTijdstipWijzigingWork;
                }
                return "";
            }

            /**
             * Extract the title from a raw SRU record. Used as a secondary sort key to keep the order stable when two records share the modification date.
             * @param {!object} record Raw SRU record.
             * @returns {string} Title, or empty string when missing.
             */
            function getRawTitle(record) {
                const meta = record.recordData.gzd.originalData.meta;
                if (meta.hasOwnProperty("owmskern") && meta.owmskern.hasOwnProperty("title") && typeof meta.owmskern.title === "string") {
                    return meta.owmskern.title;
                }
                return "";
            }

            /**
             * Extract the canonical URL from a raw SRU record. Used as a tertiary sort key.
             * @param {!object} record Raw SRU record.
             * @returns {string} Preferred URL, or empty string when missing.
             */
            function getRawUrl(record) {
                const enriched = record.recordData.gzd.enrichedData;
                if (enriched.hasOwnProperty("preferredUrl") && typeof enriched.preferredUrl === "string") {
                    return enriched.preferredUrl;
                }
                return "";
            }

            const dateA = getRawDate(a);
            const dateB = getRawDate(b);
            if (dateA !== dateB) {
                return dateA < dateB ? 1 : -1; // Newest first
            }
            return (getRawTitle(a) + getRawUrl(a)).localeCompare(getRawTitle(b) + getRawUrl(b), "nl");
        }

        /**
         * Add a single raw SRU record to appState.publicationsArray, when it is about the active location.
         * @param {!object} inputRecord Raw SRU record.
         * @returns {void}
         */
        function addPublication(inputRecord) {
            const publication = createPublication(inputRecord);
            if (publication !== null && limitToMunicipality(publication)) {
                appendPublication(publication);
            }
        }

        if (responseJson.searchRetrieveResponse.numberOfRecords === 0) {
            // Nothing to do.
            return false;
        }
        if (!responseJson.searchRetrieveResponse.hasOwnProperty("records")) {
            console.error("Unexpected malformed searchRetrieveResponse loaded: " + JSON.stringify(responseJson, null, 4));
            return false;
        }
        // The array wrapper is omitted when a *page* contains exactly one
        // record. That happens for a result set of one, but also for the last
        // page of a larger set (501 records = a page of 500 plus a page of 1).
        // numberOfRecords is the total of the whole query, not the size of this
        // page, so the shape has to be inspected instead of counted.
        const records = responseJson.searchRetrieveResponse.records.record;
        if (records === undefined || records === null) {
            console.error("Unexpected searchRetrieveResponse without records: " + JSON.stringify(responseJson, null, 4));
            return false;
        }
        if (!Array.isArray(records)) {
            addPublication(records);
            return true;
        }
        // Sort the raw records before pushing them into publicationsArray.
        records.sort(sortRecords);
        records.forEach(addPublication);
        return true;
    }

    /**
     * Hide the active municipality marker, since this overlaps the licenses.
     * @returns {void}
     */
    function hideActiveMunicipalityMarker() {
        appState.hiddenMunicipality = appState.activeMunicipality;
        appState.municipalityMarkers.forEach(function (markerObject) {
            if (markerObject.municipalityName === appState.activeMunicipality) {
                setMarkerVisibility(markerObject.marker, false);
            }
        });
    }

    /**
     * Show or hide the loading indicator.
     * @param {string} visibility Change visibility. Options: "show", or "hide".
     * @returns {void}
     */
    function setLoadingIndicatorVisibility(visibility) {
        if (visibility === "show") {
            // Show loading indicator
            appState.loadingIndicator.style.display = "block";
        } else {
            // Hide loading indicator - don't use style.visibility = "hidden", because then it keeps occupying space and prevents clicking on the map.
            appState.loadingIndicator.style.display = "none";
        }
    }

    /**
     * Show an error banner inside the map container. Unlike globalThis.alert(),
     * this works in iframes, can be styled, and does not block the UI thread.
     * @param {string} message Error message to display.
     * @returns {void}
     */
    function showError(message) {
        const banner = document.createElement("div");
        banner.setAttribute("role", "alert");
        banner.className = "errorBanner";
        banner.textContent = message;
        const container = document.getElementById("map") || document.body;
        container.appendChild(banner);
        banner.addEventListener("click", function () {
            globalThis.location.reload();
        });
    }

    /**
     * Show a brief toast notification at the bottom of the map.
     * Disappears automatically after 3 seconds.
     * @param {string} message Message to display.
     * @returns {void}
     */
    function showToast(message) {
        const toast = document.createElement("div");
        toast.className = "toastNotification";
        toast.setAttribute("role", "status");
        toast.setAttribute("aria-live", "polite");
        toast.textContent = message;
        const container = document.getElementById("map") || document.body;
        container.appendChild(toast);
        globalThis.setTimeout(function () {
            if (toast.parentNode) {
                toast.parentNode.removeChild(toast);
            }
        }, 3000);
    }

    /**
     * Download JSON.
     * @param {string} path Path and file name to retrieve, see getHistoryPath for the history.
     * @param {function} callback Function when request is successful.
     * @returns {!Promise<*>} Promise that resolves with the parsed JSON, or
     *     rejects on network error / non-OK response. The optional callback
     *     is still invoked for backward compatibility.
     */
    function getData(path, callback) {
        const url = cdnHost + path;
        console.debug("Retrieving " + url + "..");
        return fetch(url, { "method": "GET" })
            .then(function (response) {
                if (!response.ok) {
                    console.error(response);
                    throw new Error("HTTP " + response.status + " for " + url);
                }
                return response.json();
            })
            .then(function (json) {
                if (typeof callback === "function") {
                    callback(json);
                }
                return json;
            })
            .catch(function (error) {
                console.error(error);
                throw error;
            });
    }

    /**
     * Get the locations whose publications are shown with a location: a municipality is shown together
     * with its province and water boards.
     * @param {string} name Key in locations.json.
     * @returns {!Array<string>} Keys in locations.json, the location itself first.
     */
    function getSources(name) {
        const { province, waterBoards } = appState.municipalities[name];
        return province === undefined ? [name] : [name, province].concat(waterBoards);
    }

    /**
     * Get the name of a location as used in file names.
     * @param {string} name Key in locations.json.
     * @returns {string} URL-encoded name, e.g. "provincie-utrecht".
     */
    function getStorageName(name) {
        const { lookupName } = appState.municipalities[name];
        return encodeURIComponent((lookupName === undefined ? name : lookupName).toLowerCase().replace(/\s/g, "-"));
    }

    /**
     * Path of the history file of a location for one month.
     * @param {string} name Key in locations.json.
     * @param {string} period Month, formatted as "YYYY-MM".
     * @returns {string} What to put after cdnHost. That is a path, or for the years with their own repository the rest of its name:
     *     ".2025/hoorn-2025-12.json".
     */
    function getHistoryPath(name, period) {
        const periodArray = period.split("-");
        if (periodArray.length !== 2) {
            throw new Error("Invalid period: " + period);
        }
        const [year] = periodArray;
        const directory = Number(year) < FIRST_YEAR_IN_THIS_REPOSITORY ? "." + year : "/history/" + year;
        return directory + "/" + getStorageName(name) + "-" + period + ".json";
    }

    /**
     * Load the boundary of a municipality. Without it the map still works, but only shows the publications of the municipality itself.
     * @param {string} name Key in locations.json.
     * @returns {!Promise<?Array>} Rings of [lng, lat] positions, or null for a province or water board, or when loading fails.
     */
    function loadBoundary(name) {
        if (getSources(name).length === 1) {
            return Promise.resolve(null);
        }
        return getData("/boundaries/" + getStorageName(name) + ".json")
            .then(function (responseJson) {
                return responseJson.coordinates.flat();
            })
            .catch(function () {
                return null;
            });
    }

    /**
     * Is a position inside an area?
     * @param {!Array<!Array<!Array<number>>>} rings Outlines and holes, as lists of [lng, lat] positions.
     * @param {number} lat Latitude.
     * @param {number} lng Longitude.
     * @returns {boolean} True when a line from the position crosses the rings an odd number of times.
     */
    function isInsideArea(rings, lat, lng) {
        let isInside = false;
        rings.forEach(function (ring) {
            let previous = ring[ring.length - 1];
            ring.forEach(function (current) {
                if (
                    current[1] > lat !== previous[1] > lat &&
                    lng < current[0] + ((lat - current[1]) / (previous[1] - current[1])) * (previous[0] - current[0])
                ) {
                    isInside = !isInside;
                }
                previous = current;
            });
        });
        return isInside;
    }

    /**
     * Keep the boundary of the active municipality, with the box around it.
     * @param {string} municipality Key in locations.json.
     * @param {?Array<!Array<!Array<number>>>} rings Result of loadBoundary.
     * @returns {void}
     */
    function setBoundary(municipality, rings) {
        appState.boundary = rings;
        appState.boundaryBox = null;
        if (rings === null) {
            return;
        }
        const positions = rings.flat();
        const lngs = positions.map(function (position) {
            return position[0];
        });
        const lats = positions.map(function (position) {
            return position[1];
        });
        appState.boundaryBox = {
            "municipality": municipality,
            "north": Math.max(...lats),
            "south": Math.min(...lats),
            "east": Math.max(...lngs),
            "west": Math.min(...lngs)
        };
    }

    /**
     * Calculate the distance from a position outside an area to its outline. The earth is considered flat, which is
     * accurate enough for the size of a municipality.
     * @param {!Array<!Array<!Array<number>>>} rings Outlines and holes, as lists of [lng, lat] positions.
     * @param {!object} coordinate Position with "lat" and "lng".
     * @returns {number} Distance in meters.
     */
    function getDistanceToOutline(rings, coordinate) {
        const metersPerLat = 111195;
        const metersPerLng = metersPerLat * Math.cos((coordinate.lat * Math.PI) / 180);
        let distance = Infinity;
        rings.forEach(function (ring) {
            // The coordinate is the origin.
            const points = ring.map(function (position) {
                return [(position[0] - coordinate.lng) * metersPerLng, (position[1] - coordinate.lat) * metersPerLat];
            });
            let previous = points[points.length - 1];
            points.forEach(function (current) {
                const deltaX = current[0] - previous[0];
                const deltaY = current[1] - previous[1];
                const lengthSquared = deltaX * deltaX + deltaY * deltaY;
                // The closest point of the line, from 0 (previous) to 1 (current).
                const part = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, -(previous[0] * deltaX + previous[1] * deltaY) / lengthSquared));
                distance = Math.min(distance, Math.hypot(previous[0] + part * deltaX, previous[1] + part * deltaY));
                previous = current;
            });
        });
        return distance;
    }

    /**
     * Remove the locations of a publication of the active municipality that are too far outside it. Without any location
     * left it gets its marker in the center, like every publication without a location.
     *
     * A location inside the box around the boundary is accepted right away. That is nearly every one, and comparing
     * tens of thousands of locations with the boundary itself takes too long.
     * @param {!object} publication Publication object.
     * @returns {void}
     */
    function removeDistantLocations(publication) {
        const box = appState.boundaryBox;
        // The boundary of another municipality is still there while the one of a new selection is loading.
        if (box === null || box.municipality !== appState.activeMunicipality) {
            return;
        }
        publication.location = publication.location.filter(function (locatiepunt) {
            const coordinate = createCoordinate(locatiepunt);
            if (coordinate === null) {
                return false;
            }
            const { lat, lng } = coordinate;
            if (lat <= box.north && lat >= box.south && lng <= box.east && lng >= box.west) {
                return true;
            }
            return getDistanceToOutline(appState.boundary, coordinate) <= MAX_METERS_OUTSIDE_MUNICIPALITY;
        });
    }

    /**
     * Limit a publication of the province or a water board to the active municipality. Its location is
     * reduced to the part inside the municipality. An area around the whole municipality, such as the
     * entire province, gets one location in the center. One of the municipality itself only loses its mistaken locations.
     * @param {!object} publication Publication object, with its source.
     * @returns {boolean} False when the publication is not about the municipality, or has no location.
     */
    function limitToMunicipality(publication) {
        /**
         * Write a coordinate in the format of publication.location.
         * @param {!object} coordinate Coordinate.
         * @returns {string} "lat lng".
         */
        function toLocation(coordinate) {
            return coordinate.lat + " " + coordinate.lng;
        }

        if (publication.source === appState.activeMunicipality) {
            removeDistantLocations(publication);
            return true;
        }
        if (appState.boundary === null) {
            return false;
        }
        const coordinates = publication.location.map(createCoordinate).filter(Boolean);
        const locationsInside = coordinates.filter(function (coordinate) {
            return isInsideArea(appState.boundary, coordinate.lat, coordinate.lng);
        });
        if (locationsInside.length > 0) {
            publication.location = locationsInside.map(toLocation);
            return true;
        }
        const { center } = appState.municipalities[appState.activeMunicipality];
        const outline = coordinates.map(function (coordinate) {
            return [coordinate.lng, coordinate.lat];
        });
        if (outline.length > 2 && isInsideArea([outline], center.lat, center.lng)) {
            publication.location = [toLocation(center)];
            return true;
        }
        return false;
    }

    /**
     * Get the publications from a history file that are about the active location.
     * @param {?object} responseJson Content of the file, or null when it is missing.
     * @param {string} source Location that published them.
     * @returns {!Array<!object>} Publications.
     */
    function getPublicationsFromHistory(responseJson, source) {
        if (responseJson === null) {
            return [];
        }
        return responseJson.publications.filter(function (publication) {
            publication.date = new Date(publication.date);
            publication.source = source;
            return limitToMunicipality(publication);
        });
    }

    /**
     * Open an historical file, where data is stored per month. This replaces the
     * current view, because the user selected one specific month in the period
     * filter. The recent view is built by loadRecentPublications instead.
     * @param {string} period Month to display, formatted as "YYYY-MM".
     * @returns {void}
     */
    function loadHistory(period) {
        const municipality = appState.activeMunicipality;
        const sources = getSources(municipality);
        setLoadingIndicatorVisibility("show");
        clearMarkers(municipality);
        // Before loading, so the recent view also comes back when the user returns to it while the month is still loading.
        if (!appState.isHistoryActive) {
            if (appState.isFullyLoaded) {
                // Make a backup, for when the time filter is reset
                appState.publicationsArrayBackup = [].concat(appState.publicationsArray);
                console.log("Backup created");
            }
            appState.isHistoryActive = true;
        }
        setPublications([]);
        console.log("Loading historical data of " + sources.join(", "));
        const requests = sources.map(function (source) {
            const request = getData(getHistoryPath(source, period));
            return source === municipality ? request : (
                    request.catch(function () {
                        // Some water boards only publish since 2018. The municipality is shown without them.
                        return null;
                    })
                );
        });
        Promise.all([loadBoundary(municipality)].concat(requests))
            .then(function (responses) {
                if (municipality !== appState.activeMunicipality || getPeriodFilter().period !== period) {
                    // The user selected something else while we were loading.
                    return;
                }
                setBoundary(municipality, responses.shift());
                setPublications(
                    sources.flatMap(function (source, index) {
                        return getPublicationsFromHistory(responses[index], source);
                    })
                );
                addMarkers(1, false);
            })
            .catch(function (error) {
                console.error("Failed to load history of " + period, error);
                if (municipality !== appState.activeMunicipality || getPeriodFilter().period !== period) {
                    return;
                }
                setLoadingIndicatorVisibility("hide");
                showError("Er is een probleem opgetreden bij het laden van de historische bekendmakingen.\nProbeer het later nogmaals.");
            });
    }

    /**
     * Determine from which day the live request has to cover a location: the day of the most recent
     * publication in its history files, because publications can be added to that day afterwards.
     * @param {!Array<?object>} responses History files, oldest month first, null when a file is missing.
     * @returns {string} Date, formatted as "YYYY-MM-DD".
     */
    function getLiveStartDate(responses) {
        let startDate = appState.requestPeriod.startDate;
        // The live request has to cover the days of a missing file, so the
        // files after it must not move the start date past that gap.
        const firstMissing = responses.indexOf(null);
        responses.slice(0, firstMissing === -1 ? responses.length : firstMissing).forEach(function (responseJson) {
            responseJson.publications.forEach(function (publication) {
                const date = new Date(publication.date);
                if (date > startDate) {
                    startDate = date;
                }
            });
        });
        return formatDate(startDate);
    }

    /**
     * Load the recent view, history first.
     *
     * The static history files are fetched in parallel and cover everything up
     * to the last run of the update workflow, so the map fills up almost
     * immediately. Only the remaining days are then requested from the much
     * slower SRU API, for each location from the day of its most recent
     * publication. Duplicates from that overlap are skipped by appendPublication.
     *
     * A municipality is loaded together with its province and water boards.
     * @param {string} municipality Municipality to load.
     * @returns {void}
     */
    function loadRecentPublications(municipality) {
        const sources = getSources(municipality);
        const { historyFiles, startDate } = appState.requestPeriod;
        setLoadingIndicatorVisibility("show");
        setPublications([]);
        updateRecentPublications(); // Don't show those of the previous municipality while loading.
        hideActiveMunicipalityMarker();
        const requests = sources.map(function (source) {
            return Promise.all(
                historyFiles.map(function (period) {
                    return getData(getHistoryPath(source, period)).catch(function () {
                        // Not an error: the file of the running month only exists once
                        // the update workflow has run for the first time that month.
                        console.log("No history file of " + source + " for " + period + " (yet)");
                        return null;
                    });
                })
            );
        });
        Promise.all([loadBoundary(municipality)].concat(requests))
            .then(function (responses) {
                if (municipality !== appState.activeMunicipality || appState.isHistoryActive) {
                    // The user selected something else while we were loading.
                    return;
                }
                setBoundary(municipality, responses.shift());
                // Without boundary nothing of the province and water boards can be shown, so don't request it.
                appState.sources = appState.boundary === null ? [municipality] : sources;
                appState.requestPeriod.startDates = {};
                appState.sources.forEach(function (source, index) {
                    appState.requestPeriod.startDates[source] = getLiveStartDate(responses[index]);
                    responses[index].forEach(function (responseJson) {
                        getPublicationsFromHistory(responseJson, source).forEach(function (publication) {
                            if (publication.date >= startDate) {
                                appendPublication(publication);
                            }
                        });
                    });
                });
                console.log("Loaded " + appState.publicationsArray.length + " publications from history");
                // Fire the live request before rendering, so the round trip overlaps
                // with placing the markers. Rendering thousands of them takes seconds,
                // and the response cannot be processed in the meantime anyway: the
                // callback waits until this synchronous work is done.
                console.log("Requesting live data from " + JSON.stringify(appState.requestPeriod.startDates));
                loadDataForMunicipality(municipality, 1);
                if (appState.publicationsArray.length > 0) {
                    addMarkers(1, true);
                }
            })
            .catch(function (error) {
                console.error("Failed to load recent publications", error);
                setLoadingIndicatorVisibility("hide");
                showError("Er is een probleem opgetreden bij het laden van de historische bekendmakingen.\nProbeer het later nogmaals.");
            });
    }

    /**
     * Build the dt.creator part of the query.
     * A plain name is matched partially, which is what almost every municipality needs: it also catches the spelling variants KOOP (now Logius) has used
     * over the years, such as "Utrecht (Utr)" until 2015 and "Utrecht" from 2016 on. A "creators" list switches to exact matching of every term, which is
     * only correct where a partial match would swallow a neighbouring municipality, because exact matching no longer picks up unlisted variants.
     * @param {string} municipality Municipality to load.
     * @returns {string} URL-encoded CQL clause selecting that municipality.
     */
    function buildCreatorClause(municipality) {
        const data = appState.municipalities[municipality];
        if (Array.isArray(data.creators)) {
            const terms = data.creators.map(function (name) {
                return "dt.creator==%22" + encodeURIComponent(name) + "%22";
            });
            return "%28" + terms.join("%20OR%20") + "%29";
        }
        const lookupMunicipality = data.hasOwnProperty("lookupName") ? data.lookupName : municipality;
        return "dt.creator=%22" + encodeURIComponent(lookupMunicipality) + "%22";
    }

    /**
     * Build the part of the query that selects the new publications of one location.
     * @param {string} source Key in locations.json.
     * @returns {string} URL-encoded CQL clauses.
     */
    function buildSourceClause(source) {
        return (
            "dt.available%3E=" +
            appState.requestPeriod.startDates[source] +
            "%20AND%20" +
            buildCreatorClause(source) +
            "%20AND%20" +
            // The name alone does not separate the municipality of Utrecht from the province:
            encodeURIComponent(ORGANISATION_CLAUSES[getLocationType(source)])
        );
    }

    /**
     * Build the part of the query that selects the new publications of joint and national bodies. They are
     * requested for the entire country, about 30 per day, because the API cannot select them by municipality:
     * limitToMunicipality keeps the ones inside. That needs a boundary, so for a province that is opened
     * itself they only come from the history files.
     * @returns {!Array<string>} URL-encoded CQL clauses, or an empty list.
     */
    function buildJointBodyClauses() {
        const nationalBodies = Object.keys(NATIONAL_BODIES)
            .map(function (name) {
                return 'dt.creator=="' + name + '"';
            })
            .join(" OR ");
        // The location itself is the first source.
        return appState.sources
            .slice(1)
            .filter(function (source) {
                return getLocationType(source) === "provincie";
            })
            .map(function (province) {
                return (
                    "dt.available%3E=" +
                    appState.requestPeriod.startDates[province] +
                    "%20AND%20" +
                    encodeURIComponent('(w.organisatietype=="' + JOINT_BODY_TYPE + '" OR ' + nationalBodies + ")")
                );
            });
    }

    /**
     * Call the API to get live data.
     * @param {string} municipality Municipality to load.
     * @param {number} startRecord Start of batch.
     * @returns {void}
     */
    function loadDataForMunicipality(municipality, startRecord) {
        /**
         * Process the API response.
         * @param {object} responseJson Parsed JSON response from the API.
         * @returns {void}
         */
        function processResponse(responseJson) {
            if (municipality !== appState.activeMunicipality || appState.isHistoryActive) {
                // We are loading a municipality, but user selected another one.
                return;
            }
            // Publications already loaded from history stay in place, so the
            // marker offset is derived from the array instead of from the
            // startRecord of the API, which no longer matches after the
            // duplicates of the overlapping day have been skipped.
            const firstNewMarker = appState.publicationsArray.length + 1;
            if (addPublications(responseJson)) {
                // Same one-record-is-not-an-array rule as in addPublications:
                // count the page by its shape, not by numberOfRecords.
                const pageRecords = responseJson.searchRetrieveResponse.records.record;
                const recordCount = Array.isArray(pageRecords) ? pageRecords.length : 1;
                const addedCount = appState.publicationsArray.length - firstNewMarker + 1;
                console.log(
                    "Found " +
                        recordCount +
                        " bekendmakingen of " +
                        responseJson.searchRetrieveResponse.numberOfRecords +
                        " in " +
                        municipality +
                        ", " +
                        addedCount +
                        " of them new"
                );
            } else {
                console.log("No new bekendmakingen found in " + municipality);
            }
            const isMoreDataAvailable = responseJson.searchRetrieveResponse.hasOwnProperty("nextRecordPosition");
            if (isMoreDataAvailable) {
                // Add next page:
                console.log("Loading next page..");
                loadDataForMunicipality(municipality, responseJson.searchRetrieveResponse.nextRecordPosition);
            } else {
                console.log("Data retrieval complete");
                appState.isFullyLoaded = true;
            }
            addMarkers(firstNewMarker, isMoreDataAvailable);
        }

        /**
         * Fetch data and retry when something goes wrong.
         * @param {string} url URL to fetch data from.
         * @param {number} retriesLeft Number of remaining retry attempts.
         * @returns {void}
         */
        function loadDataWithRetries(url, retriesLeft) {
            if (retriesLeft <= 0) {
                console.error("Giving up loading " + url + " after " + MAX_RETRIES + " retries.");
                showError("Er is een probleem opgetreden bij het laden van de bekendmakingen van " + municipality + ".\nProbeer het later nogmaals.");
                setLoadingIndicatorVisibility("hide");
                return;
            }
            console.debug("Retrieving " + url + " (" + retriesLeft + " retries left)..");
            fetch(
                // Example: https://repository.overheid.nl/sru?query=c.product-area==officielepublicaties%20AND%20dt.available%3E=2025-04-01%20AND%20dt.available%3C=2025-05-01%20AND%20dt.creator=%22Amsterdam%22%20AND%20w.organisatietype%20any%20%22gemeente%20deelgemeente%22%20sortBy%20dt.available%20/sort.descending&maximumRecords=500&startRecord=1&httpAccept=application/json
                url,
                {
                    "method": "GET"
                }
            )
                .then(function (response) {
                    if (response.ok) {
                        response.json().then(processResponse);
                    } else {
                        console.error(response);
                        // This happens when response is 503 Service Unavailable, for example.
                        const attemptNumber = MAX_RETRIES - retriesLeft + 1;
                        console.error("Retrying in " + attemptNumber * 5 + " second(s)..");
                        setTimeout(function () {
                            loadDataWithRetries(url, retriesLeft - 1);
                        }, attemptNumber * 5000);
                    }
                })
                .catch(function (error) {
                    console.error(error);
                    const attemptNumber = MAX_RETRIES - retriesLeft + 1;
                    console.error("Retrying in " + attemptNumber * 5 + " second(s)..");
                    setTimeout(function () {
                        loadDataWithRetries(url, retriesLeft - 1);
                    }, attemptNumber * 5000);
                });
        }

        setLoadingIndicatorVisibility("show");
        const clauses = appState.sources.map(buildSourceClause).concat(buildJointBodyClauses());
        const url =
            "https://repository.overheid.nl/sru?query=c.product-area==officielepublicaties%20AND%20" +
            // A municipality, its province, its water boards and the joint bodies in one request:
            (clauses.length === 1 ? clauses[0] : "%28%28" + clauses.join("%29%20OR%20%28") + "%29%29") +
            "%20sortBy%20dt.available%20/sort.descending&maximumRecords=500&startRecord=" +
            startRecord +
            "&httpAccept=application/json";
        loadDataWithRetries(url, MAX_RETRIES);
    }

    /**
     * Make text comparable: lower case, without accents and with postcodes as one word ("1016 GV" and "1016GV").
     * @param {string} text Text.
     * @returns {string} Comparable text.
     */
    function normalizeSearchText(text) {
        return text
            .normalize("NFD")
            .replace(/\p{M}/gu, "")
            .toLowerCase()
            .replace(/\b(\d{4}) ([a-z]{2})\b/g, "$1$2");
    }

    /**
     * Split the input of the search field into words. Everything that has a meaning in a CQL query is dropped.
     * @param {string} text Input of the user.
     * @returns {!Array<string>} Words in lower case, or nothing when there are too few characters to search for.
     */
    function getSearchWords(text) {
        const words = text
            .toLowerCase()
            .replace(/[^\p{L}\p{M}\p{N}'./-]+/gu, " ")
            .split(" ")
            .map(function (word) {
                return word.replace(/^[./-]+|[./'-]+$/g, "");
            })
            .filter(function (word) {
                return word !== "";
            });
        return words.join(" ").length < SEARCH_MIN_LENGTH ? [] : words;
    }

    /**
     * Get the publications on the map that were published by the active location itself, so not by its province or water boards.
     * @returns {!Array<!object>} Publications.
     */
    function getSearchablePublications() {
        return appState.publicationsArray.filter(function (publication) {
            return publication.source === appState.activeMunicipality;
        });
    }

    /**
     * Search the publications that are already loaded. Unlike the API, this also finds parts of words.
     * @param {!Array<string>} words Words that must all be present.
     * @returns {!Array<!object>} Publications.
     */
    function findLoadedPublications(words) {
        const terms = normalizeSearchText(words.join(" ")).split(" ");
        return getSearchablePublications().filter(function (publication) {
            const text = normalizeSearchText(publication.title + " " + publication.description);
            return terms.every(function (term) {
                return text.includes(term);
            });
        });
    }

    /**
     * Complete the words the user is still typing, because the API only finds whole words: "prinsengr" becomes
     * "prinsengracht". The most used word in the titles of the loaded publications is taken.
     * @param {!Array<string>} words Words.
     * @returns {!Array<string>} Words, completed where possible.
     */
    function completeSearchWords(words) {
        const counts = new Map();
        getSearchablePublications().forEach(function (publication) {
            (publication.title.toLowerCase().match(/[\p{L}\p{M}]{4,}/gu) ?? []).forEach(function (word) {
                counts.set(word, (counts.get(word) ?? 0) + 1);
            });
        });
        return words.map(function (word) {
            const start = normalizeSearchText(word);
            let best = word;
            if (!/^[a-z]{3,}$/.test(start) || counts.has(word)) {
                return word;
            }
            counts.forEach(function (count, candidate) {
                if (count > (counts.get(best) ?? 0) && normalizeSearchText(candidate).startsWith(start)) {
                    best = candidate;
                }
            });
            return best;
        });
    }

    /**
     * Find the words to search for as well, because the API only finds whole words:
     * - the permit, decision, exemption or notification about a subject: "woonvorming" gives "woonvormingsvergunning";
     * - a word with an unfinished kind at the end: "stookvergunn" gives "stookvergunning", also when it is not in SEARCH_TERMS;
     * - terms that start with the last word, as it may be unfinished: "dakk" gives "dakkapel".
     * Hyphens do not matter: "busmelding" gives "bus-melding".
     * @param {string} word Word in lower case.
     * @param {boolean} isLast True for the last word.
     * @returns {!Array<string>} At most SEARCH_MAX_COMPLETIONS words, without the word itself.
     */
    function getSearchCompletions(word, isLast) {
        const start = word.replaceAll("-", "");
        const completions = [];
        let canBeUnfinished = isLast && !SEARCH_TERMS.includes(word);
        if (word.length < SEARCH_MIN_LENGTH) {
            return [];
        }
        const subjects = SEARCH_KINDS.flatMap(function (kind) {
            return [start + kind, start + "s" + kind, start + "en" + kind];
        });
        completions.push(
            ...SEARCH_TERMS.filter(function (term) {
                return subjects.includes(term.replaceAll("-", ""));
            })
        );
        SEARCH_KINDS.forEach(function (kind) {
            for (let length = kind.length - 1; length >= 4; length -= 1) {
                if (start.length >= length + 3 && word.endsWith(kind.slice(0, length))) {
                    canBeUnfinished = true;
                    // Four letters can be something else: "overg" is the start of "overgang".
                    if (length > 4) {
                        completions.push(word.slice(0, -length) + kind);
                    }
                }
            }
        });
        completions.push(
            ...SEARCH_TERMS.filter(function (term) {
                const plainTerm = term.replaceAll("-", "");
                return canBeUnfinished ? plainTerm.startsWith(start) : plainTerm === start;
            })
        );
        return [...new Set(completions)]
            .filter(function (completion) {
                return completion !== word;
            })
            .slice(0, SEARCH_MAX_COMPLETIONS);
    }

    /**
     * Build the clause that finds the publications with all words, or with one of the completions instead of a word.
     * @param {!Array<string>} words Words.
     * @returns {string} CQL.
     */
    function buildSearchClause(words) {
        const singleWords = [];
        const clauses = [];
        words.forEach(function (word, index) {
            const completions = getSearchCompletions(word, index === words.length - 1);
            if (completions.length === 0) {
                singleWords.push(word);
            } else {
                clauses.push('cql.textAndIndexes any "' + [word, ...completions].join(" ") + '"');
            }
        });
        if (singleWords.length > 0) {
            clauses.unshift('cql.textAndIndexes all "' + singleWords.join(" ") + '"');
        }
        return clauses.length === 1 ? clauses[0] : "(" + clauses.join(" AND ") + ")";
    }

    /**
     * Build the URL that searches the whole archive of the active location, newest first.
     * @param {!Array<string>} words Words that must all be present, somewhere in the text.
     * @param {number} startRecord Number of the first record.
     * @returns {string} URL.
     */
    function buildSearchUrl(words, startRecord) {
        // Search for what was typed as well: "molen" can be a word of its own, and not the start of "molenstraat".
        const terms = new Set([words.join(" "), completeSearchWords(words).join(" ")]);
        // Publications contain postcodes with and without a space.
        terms.forEach(function (term) {
            terms.add(term.replace(/\b(\d{4}) ([a-z]{2})\b/g, "$1$2"));
            terms.add(term.replace(/\b(\d{4})([a-z]{2})\b/g, "$1 $2"));
        });
        const clauses = [...terms].map(function (term) {
            return buildSearchClause(term.split(" "));
        });
        return (
            "https://repository.overheid.nl/sru?query=c.product-area==officielepublicaties%20AND%20" +
            buildCreatorClause(appState.activeMunicipality) +
            "%20AND%20" +
            encodeURIComponent(ORGANISATION_CLAUSES[getLocationType(appState.activeMunicipality)] + " AND (" + clauses.join(" OR ") + ")") +
            "%20sortBy%20dt.available%20/sort.descending&maximumRecords=" +
            SEARCH_PAGE_SIZE +
            "&startRecord=" +
            startRecord +
            "&httpAccept=application/json"
        );
    }

    /**
     * Get the publications and the total number of matches from the response to a search.
     * @param {!object} responseJson Response.
     * @returns {!object} Object with the publications, the total and the number of records, including unusable ones.
     */
    function parseSearchResponse(responseJson) {
        const { numberOfRecords, records } = responseJson.searchRetrieveResponse;
        if (!Number.isInteger(numberOfRecords)) {
            // The API reports an error in the query with status 200.
            throw new Error("Unexpected response: " + JSON.stringify(responseJson));
        }
        const list = [records?.record ?? []].flat(); // The array wrapper is omitted when there is only one.
        const publications = list.map(createPublication).filter(function (publication) {
            return publication !== null;
        });
        publications.forEach(function (publication) {
            publication.source = appState.activeMunicipality;
            removeDistantLocations(publication);
        });
        return { "publications": publications, "total": numberOfRecords, "recordCount": list.length };
    }

    /**
     * Stop the search that is planned or running.
     * @returns {void}
     */
    function cancelSearch() {
        globalThis.clearTimeout(appState.search.timeoutId);
        appState.search.timeoutId = null;
        appState.search.abortController?.abort();
        appState.search.abortController = null;
    }

    /**
     * Add the publications of a response to those already found.
     * @param {!object} result Result of parseSearchResponse.
     * @param {number} startRecord Number of the first record. 1 for a new search.
     * @returns {void}
     */
    function addSearchResults(result, startRecord) {
        const { search } = appState;
        const publications = startRecord === 1 ? [] : search.archive.publications;
        const keys = new Set(publications.map(getPublicationKey));
        search.archive = {
            // The records shift when something is published in the meantime.
            "publications": publications.concat(
                result.publications.filter(function (publication) {
                    return !keys.has(getPublicationKey(publication));
                })
            ),
            "total": result.total,
            // An empty page is the end, whatever the total says.
            "nextRecord": result.recordCount === 0 ? Infinity : startRecord + result.recordCount
        };
        search.cache.set(search.key, search.archive);
    }

    /**
     * Request publications from the archive. At most one request per SEARCH_INTERVAL. There is no retry.
     * @param {!Array<string>} words Words to search for.
     * @param {number} startRecord Number of the first record.
     * @returns {void}
     */
    function requestSearchResults(words, startRecord) {
        const { search } = appState;
        search.timeoutId = globalThis.setTimeout(
            function () {
                const abortController = new AbortController();
                const abortTimeoutId = globalThis.setTimeout(function () {
                    abortController.abort(new Error("No response"));
                }, 10000);
                search.timeoutId = null;
                search.abortController = abortController;
                search.lastRequestTime = Date.now();
                fetch(buildSearchUrl(words, startRecord), { "signal": abortController.signal })
                    .then(function (response) {
                        if (!response.ok) {
                            throw new Error("HTTP " + response.status);
                        }
                        return response.json();
                    })
                    .then(function (responseJson) {
                        if (search.abortController === abortController) {
                            addSearchResults(parseSearchResponse(responseJson), startRecord);
                        }
                    })
                    .catch(function (error) {
                        if (search.abortController === abortController) {
                            console.error("Search failed", error);
                            search.isFailed = true;
                        }
                    })
                    .finally(function () {
                        globalThis.clearTimeout(abortTimeoutId);
                        // Otherwise the user typed on, or selected another location.
                        if (search.abortController === abortController) {
                            search.abortController = null;
                            showSearchResults();
                        }
                    });
            },
            Math.max(0, search.lastRequestTime + SEARCH_INTERVAL - Date.now())
        );
    }

    /**
     * Check if a request is planned or running.
     * @returns {boolean} True when a response is expected.
     */
    function isSearching() {
        return appState.search.timeoutId !== null || appState.search.abortController !== null;
    }

    /**
     * Request the next publications, for the button below the list.
     * @returns {void}
     */
    function loadMoreSearchResults() {
        const { search } = appState;
        if (isSearching() || search.archive === null) {
            return;
        }
        search.isFailed = false;
        requestSearchResults(search.key.split(" "), search.archive.nextRecord);
        showSearchResults();
    }

    /**
     * Search the archive with the current input. While the user is typing, only the last input is sent.
     * @returns {void}
     */
    function scheduleSearch() {
        const { search } = appState;
        const words = getSearchWords(document.getElementById("searchInput").value);
        const key = words.join(" ");
        if (key === search.key) {
            return; // Only a space was added, for example.
        }
        cancelSearch();
        search.key = key;
        search.archive = null;
        search.isFailed = false;
        if (words.length === 0) {
            return;
        }
        if (search.cache.has(key)) {
            search.archive = search.cache.get(key);
            return;
        }
        requestSearchResults(words, 1);
    }

    /**
     * Get the publications to list, newest first. Those of the archive, because it has the loaded ones as well. Until the
     * response is there, or when it has none, the loaded ones: these are also found on a part of a word.
     * @param {!Array<string>} words Words to search for.
     * @returns {!object} Object with the publications and the total number of matches.
     */
    function getSearchResults(words) {
        const { archive } = appState.search;
        if (archive !== null && archive.total > 0) {
            return archive;
        }
        const publications = findLoadedPublications(words).sort(function (a, b) {
            return b.date - a.date;
        });
        return { "publications": publications.slice(0, SEARCH_PAGE_SIZE), "total": publications.length };
    }

    /**
     * Get the line above the search results.
     * @param {number} total Number of matches.
     * @returns {string} Text.
     */
    function getSearchStatus(total) {
        const { archive, isFailed } = appState.search;
        if (isFailed) {
            if (archive !== null) {
                return "Meer tonen lukt nu niet. Probeer het later opnieuw.";
            }
            return (
                "Zoeken in het archief lukt nu niet." + (total > 0 ? " Dit zijn alleen de publicaties op de kaart." : " Probeer het later opnieuw.")
            );
        }
        if (archive === null) {
            return "Zoeken in het archief…";
        }
        if (total === 0) {
            return "Geen publicaties gevonden. Typ hele woorden om ook in het archief te zoeken.";
        }
        return total.toLocaleString("nl-NL") + (total === 1 ? " publicatie." : " publicaties, nieuwste eerst.");
    }

    /**
     * Hide the list with search results.
     * @returns {void}
     */
    function hideSearchResults() {
        const inputElm = document.getElementById("searchInput");
        document.getElementById("searchResults").hidden = true;
        inputElm.setAttribute("aria-expanded", "false");
        inputElm.removeAttribute("aria-activedescendant");
        appState.search.activeIndex = -1;
    }

    /**
     * Highlight one of the search results, for the arrow keys.
     * @param {number} index Index of the result. Wraps around at both ends.
     * @returns {void}
     */
    function setActiveSearchResult(index) {
        const options = [...document.getElementById("searchList").children];
        if (options.length === 0) {
            return;
        }
        const activeIndex = (index + options.length) % options.length;
        appState.search.activeIndex = activeIndex;
        options.forEach(function (option, optionIndex) {
            option.setAttribute("aria-selected", String(optionIndex === activeIndex));
        });
        options[activeIndex].scrollIntoView({ "block": "nearest" });
        document.getElementById("searchInput").setAttribute("aria-activedescendant", options[activeIndex].id);
    }

    /**
     * Show the publications that match the input of the search field.
     * @returns {void}
     */
    function showSearchResults() {
        const inputElm = document.getElementById("searchInput");
        const words = getSearchWords(inputElm.value);
        // A response can arrive after the user left the field.
        if (words.length === 0 || !document.getElementById("search").contains(document.activeElement)) {
            hideSearchResults();
            return;
        }
        const { publications, total } = getSearchResults(words);
        const activeUrl = appState.search.publications[appState.search.activeIndex]?.urlDoc;
        const options = publications.map(function (publication, index) {
            const option = document.createElement("li");
            option.id = "searchResult" + index;
            option.setAttribute("role", "option");
            option.setAttribute("aria-selected", "false");
            const icon = document.createElement("img");
            icon.src = cdnHost + "/img/" + getIconName(publication.title, publication.type) + ".png";
            icon.alt = "";
            const text = document.createElement("span");
            const date = document.createElement("small");
            date.textContent = publication.date.toLocaleDateString("nl-NL", { "day": "numeric", "month": "long", "year": "numeric" });
            text.append(date, publication.title);
            option.append(icon, text);
            option.addEventListener("click", function () {
                selectSearchResult(publication);
            });
            return option;
        });
        appState.search.publications = publications;
        appState.search.activeIndex = -1;
        document.getElementById("searchList").replaceChildren(...options);
        document.getElementById("searchStatus").textContent = getSearchStatus(total);
        const moreElm = document.getElementById("searchMore");
        const { archive } = appState.search;
        moreElm.hidden = archive === null || archive.nextRecord > archive.total;
        moreElm.textContent = isSearching() ? "Laden…" : "Toon meer";
        document.getElementById("searchResults").hidden = false;
        inputElm.setAttribute("aria-expanded", "true");
        inputElm.removeAttribute("aria-activedescendant");
        // Keep the highlight when the response of the API extends the list.
        const activeIndex = publications.findIndex(function (publication) {
            return activeUrl !== undefined && publication.urlDoc === activeUrl;
        });
        if (activeIndex !== -1) {
            setActiveSearchResult(activeIndex);
        }
    }

    /**
     * Remove the marker that was added for a search result.
     * @returns {void}
     */
    function removeSearchMarker() {
        const markerObject = appState.search.markerObject;
        appState.search.markerObject = null;
        const index = appState.markersArray.indexOf(markerObject);
        // Otherwise clearMarkers already removed it.
        if (index !== -1) {
            markerObject.marker.map = null;
            appState.markersArray.splice(index, 1);
        }
    }

    /**
     * Get the marker of a search result. A publication that is not on the map, because it is too old for the selected
     * period, gets a temporary marker. The selected period stays as it is.
     * @param {!object} publication Publication object.
     * @returns {!object} Marker object.
     */
    function getSearchMarker(publication) {
        const { periodToShow } = getPeriodFilter();
        const isInPeriod = isMarkerVisible(getDaysPassed(publication.date), periodToShow);
        if (isInPeriod && publication.urlDoc !== "") {
            const existing = appState.markersArray.find(function (markerObject) {
                return markerObject.url === publication.urlDoc;
            });
            if (existing) {
                return existing;
            }
            // Outside the view, see prepareToAddMarker.
            const delayedIndex = appState.delayedMarkersArray.findIndex(function (item) {
                return item.publication.urlDoc === publication.urlDoc;
            });
            if (delayedIndex !== -1) {
                const [delayed] = appState.delayedMarkersArray.splice(delayedIndex, 1);
                return addMarker(delayed.publication, periodToShow, delayed.position);
            }
        }
        const [position] = limitLocations(publication.location);
        const markerObject = addMarker(publication, periodToShow, position ?? appState.municipalities[appState.activeMunicipality].center);
        markerObject.marker.map = appState.map;
        markerObject.month = formatMonth(publication.date);
        appState.search.markerObject = markerObject;
        return markerObject;
    }

    /**
     * Show a search result on the map, with its popup.
     * @param {!object} publication Publication object.
     * @returns {void}
     */
    function selectSearchResult(publication) {
        hideSearchResults();
        // Hides the keyboard of a phone. The popup takes the focus.
        document.getElementById("searchInput").blur();
        removeSearchMarker();
        const markerObject = getSearchMarker(publication);
        appState.map.setCenter(markerObject.position);
        if (appState.map.getZoom() >= SEARCH_MIN_ZOOM) {
            markerObject.openPublication();
            return;
        }
        // Zooming closes the popup, so open it afterwards.
        google.maps.event.addListenerOnce(appState.map, "idle", function () {
            // The user can select another location in the meantime.
            if (markerObject.marker !== null) {
                markerObject.openPublication();
            }
        });
        appState.map.setZoom(SEARCH_MIN_ZOOM);
    }

    /**
     * Empty the search field, because it searches another location from now on.
     * @returns {void}
     */
    function resetSearch() {
        const inputElm = document.getElementById("searchInput");
        if (inputElm === null) {
            return;
        }
        cancelSearch();
        appState.search.cache.clear();
        appState.search.key = "";
        appState.search.archive = null;
        appState.search.isFailed = false;
        inputElm.value = "";
        inputElm.placeholder = "Zoek in " + getNameWithType(appState.activeMunicipality);
        hideSearchResults();
    }

    /**
     * Handle the keys of the search field: arrows, Enter and Escape.
     * @param {!KeyboardEvent} event Key.
     * @returns {void}
     */
    function handleSearchKey(event) {
        const { search } = appState;
        const isOpen = !document.getElementById("searchResults").hidden;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!isOpen) {
                showSearchResults();
            }
            const isFirstUp = event.key === "ArrowUp" && search.activeIndex === -1;
            if (!document.getElementById("searchResults").hidden) {
                setActiveSearchResult(isFirstUp ? -1 : search.activeIndex + (event.key === "ArrowDown" ? 1 : -1));
            }
        } else if (event.key === "Enter" && !event.isComposing && isOpen && search.publications.length > 0) {
            event.preventDefault();
            selectSearchResult(search.publications[Math.max(0, search.activeIndex)]);
        } else if (event.key === "Escape" && isOpen) {
            // The first time only the list closes. After that, the browser empties the field.
            event.preventDefault();
            hideSearchResults();
        }
    }

    /**
     * Setup the search field.
     * @returns {void}
     */
    function initSearch() {
        const inputElm = document.getElementById("searchInput");
        if (inputElm === null) {
            return;
        }
        inputElm.addEventListener("input", function () {
            appState.search.activeIndex = -1;
            scheduleSearch();
            showSearchResults();
            document.getElementById("searchResults").scrollTop = 0;
        });
        inputElm.addEventListener("focus", showSearchResults);
        // Not when the focus moves to the button below the list.
        document.getElementById("search").addEventListener("focusout", function (event) {
            if (!event.currentTarget.contains(event.relatedTarget)) {
                hideSearchResults();
            }
        });
        document.getElementById("searchMore").addEventListener("click", function () {
            inputElm.focus(); // For the arrow keys, and because the button can disappear.
            loadMoreSearchResults();
        });
        inputElm.addEventListener("keydown", handleSearchKey);
        // Keep the focus in the field while clicking or scrolling in the list, otherwise it closes before the click.
        document.getElementById("searchResults").addEventListener("mousedown", function (event) {
            event.preventDefault();
        });
        document.getElementById("search").hidden = false;
        resetSearch();
    }

    /**
     * Clear markers, because of a different period, or municipality. This is done when the municipality is changed.
     * @param {string} municipalityToHide Municipality to show licenses from. Empty string to show all.
     * @returns {void}
     */
    function clearMarkers(municipalityToHide) {
        // Detach Advanced Markers by clearing their map property.
        // https://developers.google.com/maps/documentation/javascript/reference/advanced-markers#AdvancedMarkerElement.map
        appState.markersArray.forEach(function (markerObject) {
            markerObject.marker.map = null;
            markerObject.marker = null;
        });
        appState.hiddenMunicipality = municipalityToHide;
        appState.municipalityMarkers.forEach(function (markerObject) {
            setMarkerVisibility(markerObject.marker, markerObject.municipalityName !== municipalityToHide);
        });
        appState.markersArray = [];
        appState.delayedMarkersArray = [];
        appState.occupiedPositions = new Set();
    }

    /**
     * Populate the map with markers. This is done when the municipality is changed. Or when the time filter is changed. Or when the map is scrolled.
     * @param {boolean} isNavigationNeeded Move to different center. This is done when the municipality is changed.
     * @returns {void}
     */
    function loadData(isNavigationNeeded) {
        const municipalityComboElm = document.getElementById("idCbxMunicipality");
        if (municipalityComboElm !== null) {
            appState.activeMunicipality = municipalityComboElm.value;
            clearMarkers("");
            if (isNavigationNeeded) {
                resetSearch();
                console.log("Navigating to " + appState.activeMunicipality);
                navigateTo(appState.activeMunicipality);
            }
            if (appState.isHistoryActive && isNavigationNeeded) {
                // Switching to a different municipality while a historical
                // period is active: drop the historical view and fall back to
                // live data for the new municipality.
                appState.isHistoryActive = false;
                const periodFilter = getPeriodFilter();
                periodFilter.elm.value = appState.initialPeriod;
                updateUrlForPeriod(appState.initialPeriod);
            }
        }
        // If the active period is a historical month (e.g. because the
        // page was loaded with ?period=2022-10), show that month's static
        // history file on its own. Without this, the initial load would build
        // the recent view of the past 6 weeks and completely ignore the
        // requested historical period until the user re-selected it.
        const periodFilter = getPeriodFilter();
        if (periodFilter.isHistory) {
            appState.isFullyLoaded = false;
            loadHistory(periodFilter.period);
            return;
        }
        appState.isFullyLoaded = false;
        loadRecentPublications(appState.activeMunicipality);
    }

    /**
     * Dynamically load the AdSense library and inject the ad unit into the
     * #adOverlay container. This is called after the map and its controls
     * are fully rendered, so AdSense never sees a page without publisher
     * content (which would violate the "ads on screens without publisher
     * content" policy).
     * @returns {void}
     */
    function loadAdSense() {
        const adClient = "ca-pub-4225848132552453";
        const adSlot = "6172638630";
        const container = document.getElementById("adOverlay");
        if (!container) {
            return;
        }
        // 1. Inject the AdSense library script.
        const script = document.createElement("script");
        script.async = true;
        script.src = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=" + adClient;
        script.crossOrigin = "anonymous";
        document.head.appendChild(script);
        // 2. Create the ad unit inside the existing container.
        const ins = document.createElement("ins");
        ins.className = "adsbygoogle";
        ins.style.display = "block";
        ins.dataset.adClient = adClient;
        ins.dataset.adSlot = adSlot;
        ins.dataset.adFormat = "auto";
        ins.dataset.fullWidthResponsive = "true";
        container.appendChild(ins);
        // 3. Request the ad once the library is ready.
        script.addEventListener("load", function () {
            (globalThis.adsbygoogle = globalThis.adsbygoogle || []).push({});
        });
    }

    /**
     * Application entry point. Loads the static periods and locations
     * configuration files in parallel, then resolves the user's location and
     * kicks off the initial SRU fetch.
     * @returns {void}
     */
    function init() {
        Promise.all([getData("/periods.json"), getData("/locations.json")])
            .then(function (results) {
                const periodsJson = results[0];
                const locationsJson = results[1];
                configurePeriods(periodsJson);
                // Source: https://organisaties.overheid.nl/Gemeenten/
                appState.municipalities = locationsJson;
                getLocationAndLoadData();
            })
            .catch(function (error) {
                console.error("Failed to load configuration", error);
                setLoadingIndicatorVisibility("hide");
                showError("Er is een probleem opgetreden bij het laden van de configuratie.\nProbeer het later nogmaals.");
            });
    }

    init();
};
