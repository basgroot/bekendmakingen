"""
Fetch bekendmakingen from the SRU API and write them straight to history JSON files.

It fetches and writes in one pass, without an intermediate database. It is meant for unattended
runs (GitHub Actions) that keep the file of the running month up to date; the
authoritative export for a completed month is still produced from the archive
database, which also contains the manually reviewed corrections.

Only the Python standard library is used.

The locations -- municipalities, provinces and water boards -- come from locations.json.

Other bodies, such as Vervoerregio Amsterdam, Rijkswaterstaat and the ministries, are not in
locations.json. Their publications are requested once for the entire country, and added to the files
of the province in which they are located. Without a location they are ignored. With only a town they
get the center of its municipality, where the map also puts the publications of the municipality
itself without a location.

Fetching is incremental and driven by the data, not by the calendar. Per
location the most recent history file is located, and everything from its
last publication date onwards is requested in a single query. When that period
spans a month boundary the result is split and every affected month is written.
A run that has been missing for weeks therefore repairs itself, and the month
that just ended is completed by the first run of the new month. Use --full to
request the whole target month regardless.

After the fetch, the month that just ended is added to periods.json when it is
not offered there yet, and any older months still missing from the list are
added in the same pass. The running month stays absent: the recent view already
covers it through the live API.

A file is rewritten only when its content actually changed. The sort order of a
history file is not portable between platforms, because glibc and the Windows
CRT disagree about spaces and punctuation under the same locale name, so a byte
comparison would rewrite hundreds of unchanged files on every run.

Usage:
    python scripts/fetch_history.py                             # up to and including the current month
    python scripts/fetch_history.py --year 2026 --month 7       # up to and including a specific month
    python scripts/fetch_history.py --location Zaanstad         # single location (key name)
    python scripts/fetch_history.py --location "Provincie Utrecht"
    python scripts/fetch_history.py --history-dir /tmp/out      # write elsewhere
    python scripts/fetch_history.py --periods /tmp/periods.json # periods file elsewhere
    python scripts/fetch_history.py --full                      # ignore existing files, refetch the target month
    python scripts/fetch_history.py --dry-run                   # report only, write nothing

Output: one file per location per month, in <history-dir>/<year>/, e.g.
history/2026/'s-gravenhage-2026-08.json, in the format {"publications":[...]}.
"""

import argparse
import calendar
import json
import locale
import math
import os
import re
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import date, datetime, timedelta
from html import unescape
from html.entities import html5
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCATIONS_URL = "https://basgroot.github.io/bekendmakingen/locations.json"
SRU_ENDPOINT = "https://repository.overheid.nl/sru"
# Selects the tier of government, by the "type" of a location. The name cannot do that:
# "Utrecht" is the creator of both the municipality and the province. Deelgemeente keeps the
# Amsterdam and Rotterdam stadsdelen, which published until 2014.
ORGANISATION_CLAUSES = {
    "gemeente": 'w.organisatietype any "gemeente deelgemeente"',
    "provincie": "w.organisatietype==provincie",
    "waterschap": "w.organisatietype==waterschap",
}
# Every other body, such as Vervoerregio Amsterdam, Rijkswaterstaat and the ministries. Not a type of locations.json,
# see split_by_province. Selected by what they are not, so a new or renamed body is included by itself.
# Parliament, courts and professional organisations, such as bailiffs, never have a location.
OTHER_BODIES = "other bodies"
OTHER_BODIES_CLAUSE = (
    '(c.product-area==officielepublicaties NOT w.organisatietype any "gemeente deelgemeente" '
    'NOT w.organisatietype==provincie NOT w.organisatietype==waterschap NOT w.organisatietype=="staten generaal" '
    'NOT w.organisatietype=="rechterlijke macht" NOT w.organisatietype=="openbaar lichaam voor bedrijf en beroep")'
)
JOINT_BODY_TYPE = "regionaal samenwerkingsorgaan"
# The types in locations.json, and the stadsdelen of Amsterdam and Rotterdam until 2014.
LOCATION_TYPES = ("gemeente", "deelgemeente", "provincie", "waterschap")
# The article before the name of a national body, by its first word.
ARTICLES = {"Ministerie": "het", "Inspectie": "de", "Autoriteit": "de", "Rijksdienst": "de"}
PAGE_SIZE = 500
MAX_RETRIES = 15
RETRY_DELAY_BASE = 5  # seconds, multiplied by attempt number
REQUEST_TIMEOUT = 60
DATE_SUFFIX = "T00:00:00.000Z"
# Years around a merger in which both the predecessors and the new name are
# queried, see get_names.
TRANSITION_YEARS = 1
HISTORICAL_PERIOD = re.compile(r"^(\d{4})-(\d{2})$")

# Month names as used in the period filter, matching the existing periods.json.
DUTCH_MONTHS = (
    "januari", "februari", "maart", "april", "mei", "juni",
    "juli", "augustus", "september", "oktober", "november", "december",
)

# Field order of a publication on disk. Rebuilding every record in this order
# keeps the output byte-stable, also for records read back from an existing file.
FIELDS = ("date", "urlDoc", "urlApi", "type", "title", "description", "location")

# Five decimals is at most 65 centimeters beside the point of the source, which is invisible on the map. The digits
# after it are random, so they hardly compress: without them a download is about 22% smaller.
COORDINATE_DECIMALS = 5

# Last day to respond (YYYY-MM-DD). Written last, and only when the publication
# has it: files without it stay byte-identical.
DEADLINE_FIELD = "responseDeadline"

# Rate limiting. The repository.overheid.nl API uses a token bucket (no
# Retry-After header). Measured empirically: capacity ~115 requests, refill
# ~1 request/second. We mirror it client-side but keep a deliberate safety
# margin: the burst capacity is kept well below the server's so the server
# bucket is never drained to the edge, and the refill is slightly below the
# server's so any buffer slowly recovers. This makes HTTP 429 responses rare;
# the retry mechanism is the fallback, and a 429 also resets the limiter
# (see penalize) so we don't immediately burst again.
RATE_BUCKET_CAPACITY = 50  # tokens (server measured ~115; kept low for headroom)
RATE_REFILL_PER_SEC = 0.85  # tokens/second (server measured ~1.0)


class RateLimiter:
    """Simple token-bucket limiter mirroring the server's rate limit.

    Allows an initial burst up to ``capacity`` and then paces requests at
    ``refill_per_sec`` tokens per second.
    """

    def __init__(self, capacity, refill_per_sec):
        self.capacity = capacity
        self.refill = refill_per_sec
        self.tokens = float(capacity)
        self.last = time.monotonic()

    def acquire(self):
        """Block until a token is available, then consume one."""
        while True:
            now = time.monotonic()
            self.tokens = min(self.capacity, self.tokens + (now - self.last) * self.refill)
            self.last = now
            if self.tokens >= 1:
                self.tokens -= 1
                return
            time.sleep((1 - self.tokens) / self.refill)

    def penalize(self):
        """Back off after a server-side rate-limit hit.

        Drops any accumulated tokens (including those gained during the retry
        sleep) so the next request is paced from scratch instead of bursting.
        """
        self.tokens = 0.0
        self.last = time.monotonic()


# --------------------------------------------------------------------------
# Locations
# --------------------------------------------------------------------------


def load_locations(source):
    """Load the locations from a local path or an URL."""
    if source.startswith("http://") or source.startswith("https://"):
        print(f"Loading locations from {source}")
        req = Request(source, method="GET")
        with urlopen(req, timeout=REQUEST_TIMEOUT) as resp:
            return json.loads(resp.read().decode("utf-8"))
    print(f"Loading locations from {source}")
    with open(source, "r", encoding="utf-8") as f:
        return json.load(f)


def get_lookup_name(key, data):
    """Get the name this municipality is known by outside its own entry.

    It is the creator queried at the SRU API, unless a "creators" list overrides
    that, and it is always the basis for the file name. Those two roles cannot be
    split without renaming existing history files, which is why a municipality
    whose creator differs from its file name carries both fields: "Bergen
    (Limburg)" keeps lookupName "Bergen" so its files stay bergen-*.json, while
    its creators list points at the real terms "Bergen (L)" and "Bergen (Li)",
    plus "Bergen (LI)", the name organisaties.overheid.nl uses since December 2026.
    """
    return data["lookupName"] if "lookupName" in data else key


def get_storage_name(key, data):
    """Get the storage name (lowercase, hyphenated) used in the file name."""
    return get_lookup_name(key, data).lower().replace(" ", "-")


# --------------------------------------------------------------------------
# XML parsing (namespace-agnostic; mirrors getType/getDate/... in map.js)
# --------------------------------------------------------------------------


def local_tag(element):
    """Return the tag of an element without its namespace."""
    tag = element.tag
    if "}" in tag:
        return tag.split("}", 1)[1]
    return tag


def find_elements(element, local_name):
    """Find all descendant elements matching local_name (namespace-agnostic)."""
    if element is None:
        return []
    return [child for child in element.iter() if local_tag(child) == local_name]


def find_element(element, local_name):
    """Find first descendant element matching local_name."""
    results = find_elements(element, local_name)
    return results[0] if results else None


def get_elm_text(element, local_name):
    """Extract text from first descendant matching local_name (namespace-agnostic)."""
    if element is None:
        return None
    for child in element.iter():
        if local_tag(child) == local_name and child.text:
            return child.text.strip()
    return None


def convert_rijksdriehoek(x, y):
    """Convert Dutch Rijksdriehoek (RD New) coordinates to WGS84 lat/lng."""
    ref_rd_x = 155000
    ref_rd_y = 463000
    dx = (x - ref_rd_x) * 1e-5
    dy = (y - ref_rd_y) * 1e-5
    sum_n = (
        3235.65389 * dy
        + -32.58297 * dx**2
        + -0.2475 * dy**2
        + -0.84978 * dx**2 * dy
        + -0.0655 * dy**3
        + -0.01709 * dx**2 * dy**2
        + -0.00738 * dx
        + 0.0053 * dx**4
        + -0.00039 * dx**2 * dy**3
        + 0.00033 * dx**4 * dy
        + -0.00012 * dx * dy
    )
    sum_e = (
        5260.52916 * dx
        + 105.94684 * dx * dy
        + 2.45656 * dx * dy**2
        + -0.81885 * dx**3
        + 0.05594 * dx * dy**3
        + -0.05607 * dx**3 * dy
        + 0.01199 * dy
        + -0.00256 * dx**3 * dy**2
        + 0.00128 * dx * dy**4
        + 0.00022 * dy**2
        + -0.00022 * dx**2
        + 0.00026 * dx**5
    )
    lat = 52.15517 + sum_n / 3600
    lng = 5.387206 + sum_e / 3600
    return lat, lng


TYPE_VERKEERSBESLUIT_MAP = {
    "aanwijzen parkeerplaats voor het opladen van elektrische voertuigen": "laadpaal",
    "tijdelijke verkeersmaatregel van kortere duur dan 4 maanden": "tvm",
    "tijdelijke verkeersmaatregel van langere duur dan 4 maanden": "tvm",
    "regelmatig terugkerende tijdelijke verkeersmaatregel": "tvm",
    "plaatsing of verwijdering van verkeerstekens": "verkeersbesluit",
    "aanbrengen van voorzieningen ter regeling van het verkeer (fysieke maatregel)": "verkeersbesluit",
    "maatregel(en) tot wijziging van de inrichting van de weg": "verkeersbesluit",
}

KNOWN_ACTIVITEITEN = [
    "bouwen",
    "slopen",
    "uitweg en inrit",
    "kappen",
    "milieu",
    "natuur",
    "reclame",
    "brandveilig gebruik",
    "ruimtelijke ordening",
]


def correct_swapped_coordinate(coord):
    """Swap back Rijksdriehoek x and y that the source has in the wrong order.

    In RD x (at most 280 km) is always smaller than y (at least 306 km). For some publications of
    2014 the government swapped the two before converting them to WGS84, which puts them around
    Germany. Every swapped point in the Netherlands ends up in the area checked first, and no point
    in the Netherlands is in it. Anything else is returned unchanged, also when it cannot be parsed.
    """
    try:
        lat, lng = (float(part) for part in coord.split())
    except ValueError:
        return coord
    if not (47.5 < lat < 50.7 and 7.2 < lng < 12.5):
        return coord
    # There is no exact inverse of convert_rijksdriehoek: approach x and y step by step.
    x, y = 155000.0, 463000.0
    for _ in range(60):
        current_lat, current_lng = convert_rijksdriehoek(x, y)
        x += (lng - current_lng) * 68000  # meters per degree
        y += (lat - current_lat) * 111200
    if not (300000 < x < 625000 and 0 < y < 290000):
        return coord
    lat, lng = convert_rijksdriehoek(y, x)
    return f"{round(lat, 13)} {round(lng, 13)}"


def get_type(gzd_elm, warnings):
    """Extract activity type from gzd element, matching the JS getType logic."""
    tvb = get_elm_text(gzd_elm, "typeVerkeersbesluit")
    if tvb:
        if tvb in TYPE_VERKEERSBESLUIT_MAP:
            return TYPE_VERKEERSBESLUIT_MAP[tvb]
        warnings.add(f"Unexpected typeVerkeersbesluit: '{tvb}'")

    activiteit = get_elm_text(gzd_elm, "activiteit")
    if activiteit:
        if activiteit in KNOWN_ACTIVITEITEN:
            return activiteit
        warnings.add(f"Unexpected activiteit: '{activiteit}'")

    type_val = get_elm_text(gzd_elm, "type")
    if type_val:
        return type_val.lower()
    return "onbekend"


def get_publication_date(gzd_elm, fallback_date):
    """Extract publication date (YYYY-MM-DD) from gzd element."""
    available = get_elm_text(gzd_elm, "available")
    if available:
        return available[:10]
    datum = get_elm_text(gzd_elm, "datumTijdstipWijzigingWork")
    if datum:
        return datum[:10]
    return fallback_date


# A complete HTML character reference. The closing semicolon is required: without it, plain text
# such as "&notaris" would be damaged ("&not" is a valid reference).
HTML_REFERENCE = re.compile(r"&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);")


def decode_html(text):
    """Decode HTML character references that are left in the text, because some sources escape it twice.

    Repeats until nothing changes, for "&amp;amp;". Unknown names, such as "Meze&Mangal;", are kept.
    """
    def decode(match):
        reference = match.group(0)
        if reference[1] == "#" or reference[1:] in html5:
            return unescape(reference)
        return reference

    while True:
        decoded = HTML_REFERENCE.sub(decode, text)
        if decoded == text:
            return text
        text = decoded


# Characters without any width that some sources leave in the text, where they break searching: soft
# hyphen, zero width space, left-to-right mark and word joiner.
INVISIBLE_CHARACTERS = re.compile("[\u00ad\u200b\u200e\u2060]")
# A tab or line break, including the whitespace around it.
LINE_WHITESPACE = re.compile(r"\s*[\t\r\n]\s*")


def clean_text(text):
    """Clean a title or description: decode HTML, drop invisible characters, replace tabs and line breaks by a space."""
    text = INVISIBLE_CHARACTERS.sub("", decode_html(text))
    return LINE_WHITESPACE.sub(" ", text).strip()


def get_title(gzd_elm, type_val):
    """Extract title from gzd element."""
    for name in ("title", "abstract", "alternative"):
        value = clean_text(get_elm_text(gzd_elm, name) or "")
        if value:
            return value
    return type_val


def get_description(gzd_elm):
    """Extract description from gzd element."""
    for name in ("abstract", "title"):
        value = clean_text(get_elm_text(gzd_elm, name) or "")
        if value:
            return value
    return "-"


def get_elm_texts(element, local_name):
    """Extract the text of every descendant matching local_name (namespace-agnostic)."""
    return [child.text.strip() for child in find_elements(element, local_name) if child.text and child.text.strip()]


def process_coordinate(coord_list, gebiedsmarkering):
    """Extract coordinates from a gebiedsmarkering element into coord_list."""

    def add_coord(coord):
        coord = correct_swapped_coordinate(coord)
        if coord not in coord_list:
            coord_list.append(coord)

    def process_line(locatiegebied):
        if locatiegebied.startswith("LINESTRING"):
            coords = locatiegebied.replace("LINESTRING(", "").replace(")", "").split(",")
            for c in coords:
                parts = c.strip().split(" ")
                if len(parts) == 2:
                    add_coord(f"{parts[1]} {parts[0]}")
        else:
            add_coord(locatiegebied.replace(",", " "))

    def process_polygon(locatiegebied):
        if locatiegebied.startswith("POLYGON"):
            cleaned = re.sub(r"^POLYGON\s*", "", locatiegebied)
            cleaned = cleaned.replace("(", "").replace(")", "")
            for c in cleaned.split(","):
                parts = c.strip().split(" ")
                if len(parts) == 2:
                    add_coord(f"{parts[1]} {parts[0]}")
        elif locatiegebied.startswith("LINESTRING"):
            process_line(locatiegebied)
        elif " " in locatiegebied:
            for c in locatiegebied.split(" "):
                add_coord(c.replace(",", " "))
        else:
            add_coord(locatiegebied.replace(",", " "))

    def process_point_legacy(geometrie):
        if geometrie.startswith("POLYGON"):
            cleaned = re.sub(r"^POLYGON\s*", "", geometrie)
            cleaned = cleaned.replace("(", "").replace(")", "")
            for c in cleaned.split(","):
                parts = c.strip().split()
                if len(parts) == 2:
                    lat, lng = convert_rijksdriehoek(float(parts[0]), float(parts[1]))
                    add_coord(f"{lat} {lng}")
        else:
            coords = geometrie.replace("POINT", "").replace("(", "").replace(")", "").split()
            if len(coords) == 2:
                lat, lng = convert_rijksdriehoek(float(coords[0]), float(coords[1]))
                add_coord(f"{lat} {lng}")

    locatiepunt = get_elm_text(gebiedsmarkering, "locatiepunt")
    punt_elm = find_element(gebiedsmarkering, "Punt")
    punt_geometrie = get_elm_text(punt_elm, "geometrie") if punt_elm is not None else None
    # A road of several segments has one locatiegebied per segment.
    locatiegebieden = get_elm_texts(gebiedsmarkering, "locatiegebied")

    children = list(gebiedsmarkering)
    tag_name = local_tag(children[0]) if children else None

    if tag_name == "Punt" and locatiepunt:
        add_coord(locatiepunt)
    elif tag_name == "Punt" and punt_geometrie:
        process_point_legacy(punt_geometrie)
    elif tag_name in ("Adres", "Hectometerpaal") and locatiepunt:
        add_coord(locatiepunt)
    elif tag_name in ("Vlak", "Perceel", "Buurt", "Wijk", "GeometrieRef"):
        for locatiegebied in locatiegebieden:
            process_polygon(locatiegebied)
    elif tag_name in ("Weg", "Lijn"):
        for locatiegebied in locatiegebieden:
            process_line(locatiegebied)
    elif tag_name in ("Gemeente", "Woonplaats", "Waterschap", "Provincie"):
        pass  # Ignore: too coarse to place on the map. For the town of another body, see parse_publications.


def get_town_point(geometrie):
    """Return a point in a town as "lat lng", from its outline in Rijksdriehoek coordinates.

    Halfway its height, in the middle of the widest part. The middle of the entire outline can be
    outside the town: the one of Blaricum is in Eemnes.
    """
    rings = [
        [tuple(float(part) for part in pair.split()) for pair in ring.split(",")]
        for ring in re.findall(r"\(([^()]+)\)", geometrie)
    ]
    heights = [y for ring in rings for _, y in ring]
    # Just beside the middle, to stay clear of the points of the outline.
    height = (min(heights) + max(heights)) / 2 + 0.01
    crossings = sorted(
        x1 + (x2 - x1) * (height - y1) / (y2 - y1)
        for ring in rings for (x1, y1), (x2, y2) in zip(ring, ring[1:], strict=False) if (y1 > height) != (y2 > height)
    )
    west, east = max(zip(crossings[::2], crossings[1::2], strict=False), key=lambda part: part[1] - part[0])
    lat, lng = convert_rijksdriehoek((west + east) / 2, height)
    return f"{lat} {lng}"


class SruResponseError(ValueError):
    """An SRU protocol error, with an explicit retry policy."""

    def __init__(self, message, retryable=True):
        super().__init__(message)
        self.retryable = retryable


def is_other_body(organisation_type):
    """Whether a publication is from another body than a municipality, province or water board."""
    return bool(organisation_type) and organisation_type.lower() not in LOCATION_TYPES


def get_body_name(creator, organisation_type):
    """Return how to refer to another body: "Vervoerregio Amsterdam", "het Ministerie van Defensie"."""
    article = ARTICLES.get(creator.split(" ")[0])
    return f"{article} {creator}" if article and organisation_type.lower() != JOINT_BODY_TYPE else creator


def add_body_name(description, creator, organisation_type):
    """Add the name of another body on its own line: its publications are in the file of a province.

    createPublication in map.js adds the same line to the live publications, and getPublishedText recognises it.
    """
    if not is_other_body(organisation_type):
        return description
    return f"{description}\nDit is een publicatie van {get_body_name(creator, organisation_type)}."


def parse_publications(xml_text, fallback_date, warnings):
    """Parse an SRU XML response. Returns (publications, total, next_record_position)."""
    root = ET.fromstring(xml_text)
    if local_tag(root) != "searchRetrieveResponse":
        raise SruResponseError(f"Unexpected SRU response root: {local_tag(root)}")

    # Diagnostics may replace the whole response or an individual record.
    # Neither may be interpreted as a successful empty result.
    diagnostics = find_elements(root, "diagnostic")
    if diagnostics:
        messages = []
        retryable = True
        # SRU diagnostic codes: general system error, system unavailable,
        # and record temporarily unavailable. Other diagnostics fail promptly.
        transient_uris = {f"info:srw/diagnostic/1/{code}" for code in (1, 2, 64)}
        for diagnostic in diagnostics:
            uri = get_elm_text(diagnostic, "uri") or "unknown diagnostic"
            message = get_elm_text(diagnostic, "message") or ""
            details = get_elm_text(diagnostic, "details") or ""
            messages.append(" - ".join(part for part in (uri, message, details) if part))
            retryable = retryable and uri in transient_uris
        raise SruResponseError("SRU diagnostic: " + "; ".join(messages), retryable=retryable)

    def metadata_integer(name, required=True):
        # Read response-level metadata, not similarly named fields in record data.
        elements = [child for child in root if local_tag(child) == name]
        if not elements and not required:
            return None
        if len(elements) != 1 or not re.fullmatch(r"[0-9]+", (elements[0].text or "").strip()):
            raise SruResponseError(f"Missing or invalid SRU {name}")
        return int(elements[0].text)

    total = metadata_integer("numberOfRecords")
    next_pos = metadata_integer("nextRecordPosition", required=False)
    if next_pos is not None and next_pos < 1:
        raise SruResponseError("SRU nextRecordPosition must be positive")

    records_containers = [child for child in root if local_tag(child) == "records"]
    records = [record for container in records_containers for record in container if local_tag(record) == "record"]
    if not records:
        if total != 0 or next_pos is not None:
            raise SruResponseError("SRU response has no records but reports results or a next page")
        return [], 0, None
    if total == 0:
        raise SruResponseError("SRU response contains records but reports zero results")

    publications = []
    for record_index, record_elm in enumerate(records, start=1):
        record_label = (
            get_elm_text(record_elm, "recordIdentifier")
            or get_elm_text(record_elm, "identifier")
            or f"page record {record_index}"
        )
        try:
            gzd_elm = find_element(record_elm, "gzd")
            if gzd_elm is None:
                raise ValueError("missing gzd publication data")
            enriched = find_element(gzd_elm, "enrichedData")
            type_val = get_type(gzd_elm, warnings)
            preferred_url = get_elm_text(enriched, "preferredUrl")
            url = get_elm_text(enriched, "url")

            location = []
            for geometry_index, gm in enumerate(find_elements(gzd_elm, "gebiedsmarkering"), start=1):
                try:
                    process_coordinate(location, gm)
                except (ValueError, OverflowError) as e:
                    # A malformed coordinate must not discard the publication.
                    # Retain any usable locations and continue with other geometries.
                    warnings.add(
                        f"SRU record {record_label}, geometry {geometry_index}: {e}; "
                        "publication retained with partial or no location"
                    )

            creator = get_elm_text(gzd_elm, "creator") or ""
            organisation_type = get_elm_text(gzd_elm, "organisatietype") or ""
            publication = {
                "date": get_publication_date(gzd_elm, fallback_date),
                "urlDoc": preferred_url or url or "",
                "urlApi": url or "",
                "type": type_val,
                "title": get_title(gzd_elm, type_val),
                "description": add_body_name(get_description(gzd_elm), creator, organisation_type),
                "location": location,
                # Not in the files, see split_by_province.
                "creator": creator,
                "towns": [],
            }
            if is_other_body(organisation_type) and not location:
                for town in find_elements(gzd_elm, "Woonplaats"):
                    geometrie = get_elm_text(town, "geometrie")
                    if geometrie:
                        try:
                            publication["towns"].append(get_town_point(geometrie))
                        except ValueError as e:
                            warnings.add(f"SRU record {record_label}, unusable outline of a town: {e}")
            deadline = get_elm_text(gzd_elm, "datumEindeReactietermijn")
            if deadline and re.fullmatch(r"\d{4}-\d{2}-\d{2}", deadline):
                publication[DEADLINE_FIELD] = deadline
            publications.append(publication)
        except Exception as e:  # noqa: BLE001 - fail the municipality instead of silently losing a record
            raise SruResponseError(f"Cannot parse SRU record {record_label}: {e}", retryable=False) from e

    return publications, total, next_pos


# --------------------------------------------------------------------------
# Fetching
# --------------------------------------------------------------------------


def get_names(data, lookup_name, year):
    """Return the names to query for a year, before build_sources turns them into queries.

    Before a merger the predecessors are queried, after it the municipality
    itself. The switch is not clean in practice: predecessors keep publishing
    under their own name for months (Weesp until March 2022, Groesbeek all of
    2015), and a new name can appear before the merger year (De Fryske Marren
    from July 2015). Within TRANSITION_YEARS of the merger year both are
    queried; deduplicate drops a record that is found twice.
    """
    if "origin" not in data:
        return [lookup_name]
    merger_year = data["origin"]["year"]
    predecessors = list(data["origin"]["municipalities"])
    if year < merger_year - TRANSITION_YEARS:
        return predecessors
    if year <= merger_year + TRANSITION_YEARS:
        return predecessors + ([] if lookup_name in predecessors else [lookup_name])
    return [lookup_name]


def build_sources(names, lookup_name, creators):
    """Turn the names to query into (label, creators) pairs.

    The label is for logging, the creators select the records, see
    build_creator_clause. Without a "creators" list every name is its own
    partial match. With one, the municipality's own name and every origin name
    that appears in the list are covered by a single exact query on that list,
    and only the remaining origin names keep their partial match. The reason for
    the list -- a partial match that catches an unrelated creator -- applies to
    an old name just as much: "Loosdrecht" partially matches only "Plassenschap
    Loosdrecht e.o.", so Hilversum lists it among its creators.
    """
    if not creators:
        return [(name, name) for name in names]
    sources = []
    exact_added = False
    for name in names:
        if name == lookup_name or name in creators:
            if not exact_added:
                sources.append((lookup_name, creators))
                exact_added = True
        else:
            sources.append((name, name))
    return sources


def build_creator_clause(creators):
    """Build the dt.creator part of the query.

    A plain string is matched partially, which is what almost every municipality
    needs: it also catches the spelling variants KOOP (now Logius) has used over
    the years, such as "Utrecht (Utr)" until 2015 and "Utrecht" from 2016 on.

    A list switches to exact matching of every term. That is only correct where
    a partial match would swallow another municipality, because exact matching
    no longer picks up variants that are not listed.
    """
    if isinstance(creators, str):
        return f"dt.creator=%22{quote(creators)}%22"
    return "%28" + "%20OR%20".join(f"dt.creator==%22{quote(name)}%22" for name in creators) + "%29"


def build_url(creators, start_date, end_date, start_record, page_size, location_type="gemeente"):
    """Build the SRU query URL for one page. OTHER_BODIES are requested all at once."""
    if location_type == OTHER_BODIES:
        selection = quote(OTHER_BODIES_CLAUSE, safe="=()")
    else:
        selection = f"{build_creator_clause(creators)}%20AND%20{quote(ORGANISATION_CLAUSES[location_type], safe='=')}"
    return (
        f"{SRU_ENDPOINT}?query="
        f"c.product-area==officielepublicaties"
        f"%20AND%20dt.available%3E={start_date}"
        f"%20AND%20dt.available%3C={end_date}"
        f"%20AND%20{selection}"
        f"%20sortBy%20dt.available%20/sort.descending"
        f"&maximumRecords={page_size}&startRecord={start_record}"
        f"&httpAccept=application/xml"
    )


def fetch_publications(municipality, creators, start_date, end_date, limiter, warnings, location_type="gemeente"):
    """Fetch publications for one location between two dates, inclusive.

    ``municipality`` is only used for logging; ``creators`` selects the records,
    see build_creator_clause, within the tier of government of ``location_type``.
    The period may span several months; the caller splits the result. Returns (publications, success). On failure success is
    False and the caller must leave any existing file untouched.
    """
    fallback_date = start_date

    all_pubs = []
    start_record = 1
    page_size = PAGE_SIZE
    retries_left = MAX_RETRIES
    attempt = 0

    while True:
        api_url = build_url(creators, start_date, end_date, start_record, page_size, location_type)
        try:
            limiter.acquire()
            req = Request(api_url, method="GET")
            with urlopen(req, timeout=REQUEST_TIMEOUT) as resp:
                status = resp.status
                xml_text = resp.read().decode("utf-8")

            if not xml_text.strip():
                if page_size > 10:
                    new_size = page_size // 2
                    print(f"  {municipality}: empty response with page size {page_size}, reducing to {new_size}")
                    page_size = new_size
                    continue
                raise ValueError(f"Empty response (HTTP {status})")

            if not xml_text.strip().startswith("<"):
                preview = xml_text[:200].replace("\n", " ")
                raise ValueError(f"Non-XML response (HTTP {status}): {preview}")

            pubs, total, next_pos = parse_publications(xml_text, fallback_date, warnings)
            all_pubs.extend(pubs)
            attempt = 0  # Reset on success

            if total > 0 and start_record > 1:
                print(f"  {municipality}: loading {start_record}-{min(start_record + len(pubs) - 1, total)} of {total}")

            if next_pos:
                start_record = next_pos
                retries_left = MAX_RETRIES
            else:
                break

        except Exception as e:  # noqa: BLE001 - transport and retryable protocol errors are retried
            if isinstance(e, SruResponseError) and not e.retryable:
                print(f"  FAILED: {municipality}: {e}")
                print(f"    URL: {api_url}")
                return [], False
            if isinstance(e, HTTPError):
                error_msg = f"HTTP {e.code} {e.reason}"
                try:
                    body = e.read().decode("utf-8")[:200].replace("\n", " ")
                    if body:
                        error_msg += f" - {body}"
                except Exception:
                    pass
                is_rate_limited = e.code == 429
            elif isinstance(e, (URLError, TimeoutError, ValueError)):
                error_msg = f"{type(e).__name__}: {e}"
                is_rate_limited = False
            else:
                error_msg = f"{type(e).__name__}: {e}"
                is_rate_limited = False

            if retries_left <= 0:
                print(f"  FAILED: {municipality} after {MAX_RETRIES} attempts. {error_msg}")
                print(f"    URL: {api_url}")
                return [], False

            retries_left -= 1
            attempt += 1
            delay = 10 * attempt if is_rate_limited else RETRY_DELAY_BASE * attempt
            position = f" from record {start_record}" if start_record > 1 else ""
            print(f"  Retrying {municipality}{position} ({retries_left} retries left) in {delay}s.. {error_msg}")
            time.sleep(delay)
            if is_rate_limited:
                limiter.penalize()

    return all_pubs, True


# --------------------------------------------------------------------------
# Other bodies
# --------------------------------------------------------------------------


def load_boundaries(locations):
    """Read the boundary of every municipality. Returns a list of (province, center, box, rings).

    A missing file raises an error: without it, publications would silently disappear.
    """
    boundaries = []
    for key, data in locations.items():
        if "province" not in data:
            continue
        path = os.path.join(REPO_ROOT, "boundaries", f"{get_storage_name(key, data)}.json")
        with open(path, encoding="utf-8") as f:
            rings = [ring for polygon in json.load(f)["coordinates"] for ring in polygon]
        lngs = [lng for ring in rings for lng, _ in ring]
        lats = [lat for ring in rings for _, lat in ring]
        center = f"{data['center']['lat']} {data['center']['lng']}"
        boundaries.append((data["province"], center, (min(lats), max(lats), min(lngs), max(lngs)), rings))
    return boundaries


def is_inside(rings, lat, lng):
    """Whether a point is inside an area. A hole is a ring as well: every ring that is crossed switches sides."""
    inside = False
    for ring in rings:
        for (lng1, lat1), (lng2, lat2) in zip(ring, ring[1:], strict=False):
            if (lat1 > lat) != (lat2 > lat) and lng < (lng2 - lng1) * (lat - lat1) / (lat2 - lat1) + lng1:
                inside = not inside
    return inside


def find_municipalities(location, boundaries):
    """Return the (province, center) of the municipality of every point of a location that is in one."""
    result = []
    for point in location:
        try:
            lat, lng = (float(part) for part in point.split())
        except ValueError:
            continue
        for province, center, (south, north, west, east), rings in boundaries:
            if south <= lat <= north and west <= lng <= east and is_inside(rings, lat, lng):
                result.append((province, center))
                break
    return result


def find_province(location, boundaries):
    """Return the province with most of the points of a location, or None when no point is in a municipality."""
    counts = {}
    for province, _ in find_municipalities(location, boundaries):
        counts[province] = counts.get(province, 0) + 1
    return max(counts, key=counts.get) if counts else None


def split_by_province(publications, boundaries):
    """Divide the publications over the provinces, by key in locations.json. The ones without a location are left out.

    Every publication gets a single province, so it is never in two files. "towns" has a point in every town of a publication. Only
    without a location these count, and give the center of the municipality.
    """
    result = {}
    for pub in publications:
        location = pub["location"]
        if not location:
            # Two towns in the same municipality give one point.
            location = list(dict.fromkeys(center for _, center in find_municipalities(pub.get("towns", []), boundaries)))
        province = find_province(location, boundaries)
        if province is not None:
            result.setdefault(province, []).append({**pub, "location": location})
    return result


def summarize_bodies(publications, by_province):
    """Return lines of text with the number of publications per body, and how many of them have a location."""
    totals = Counter(pub["creator"] for pub in publications)
    used = Counter(pub["creator"] for pubs in by_province.values() for pub in pubs)
    lines = [f"{name}: {count} of {totals[name]}" for name, count in used.most_common()]
    unused = [count for name, count in totals.items() if name not in used]
    if unused:
        lines.append(f"{len(unused)} bodies without any location: 0 of {sum(unused)}")
    return lines


def round_locations(location):
    """Round every point to COORDINATE_DECIMALS, without zeros at the end. Points that become equal are kept once.

    A point that cannot be parsed is returned unchanged.
    """
    result = {}
    for coord in location:
        try:
            lat, lng = (float(part) for part in coord.split())
            coord = " ".join(f"{value:.{COORDINATE_DECIMALS}f}".rstrip("0").rstrip(".") for value in (lat, lng))
        except ValueError:
            pass
        result[coord] = None
    return list(result)


def normalize(pub):
    """Rebuild a publication in the canonical field order, with a plain date and rounded locations."""
    result = {}
    for field in FIELDS:
        value = pub.get(field)
        if field == "date" and isinstance(value, str):
            value = value[:10]
        elif field == "location":
            value = round_locations(value or [])
        elif value is None:
            value = ""
        result[field] = value
    if pub.get(DEADLINE_FIELD):
        result[DEADLINE_FIELD] = pub[DEADLINE_FIELD]
    return result


def deduplicate(publications):
    """Remove duplicates without collapsing distinct publications that lack URLs.

    Document URL + date matches the archive database's unique key. Without a
    document URL, prefer the API URL. If neither exists, use the frontend's
    date/title/description fallback. The first occurrence wins, so freshly
    fetched records must be passed before existing ones.
    """
    seen = set()
    result = []
    for pub in publications:
        if pub["urlDoc"]:
            key = ("document", pub["date"], pub["urlDoc"])
        elif pub["urlApi"]:
            key = ("api", pub["date"], pub["urlApi"])
        else:
            key = ("content", pub["date"], pub["title"], pub["description"])
        if key not in seen:
            seen.add(key)
            result.append(pub)
    return result


# --------------------------------------------------------------------------
# Writing
# --------------------------------------------------------------------------


def sort_key(pub):
    """Sort by date, then by lowercase(title)+urlDoc using Dutch locale.

    Note that the resulting order is not portable: glibc ignores spaces and
    punctuation at the primary collation level while the Windows CRT does not,
    so the same locale name yields a different order on Linux than on Windows.
    That is why a file is rewritten only when its content changed (see
    signature), not when merely its order would differ.
    """
    return (pub["date"], locale.strxfrm(pub["title"].lower() + pub["urlDoc"]))


def signature(publications):
    """Order-independent fingerprint of a set of publications.

    Used to decide whether a file has to be rewritten. Comparing rendered bytes
    would also flag a pure reordering, which happens whenever this script runs on
    a different platform than the one that produced the file.
    """
    return sorted(json.dumps(pub, ensure_ascii=False, sort_keys=True, separators=(",", ":")) for pub in publications)


def render(publications):
    """Render publications in the exact on-disk history format."""
    if not publications:
        return '{"publications":[\n]}'
    content = '{"publications":['
    for i, pub in enumerate(publications):
        content += ("\n" if i == 0 else ",\n") + json.dumps(pub, ensure_ascii=False, separators=(",", ":"))
    return content + "\n]}"


def write_atomic(filepath, content):
    """Replace a history file only after its complete contents are on disk."""
    directory = os.path.dirname(filepath)
    os.makedirs(directory, exist_ok=True)
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", newline="\n", dir=directory,
            prefix=".fetch-history-", suffix=".tmp", delete=False,
        ) as f:
            temporary_path = f.name
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        # Keep the temporary file's owner-only permissions; Git runs as the same user.
        os.replace(temporary_path, filepath)
    finally:
        if temporary_path is not None and os.path.exists(temporary_path):
            os.unlink(temporary_path)


def history_path(history_dir, storage_name, year, month):
    """Path of the history file of one location for one month."""
    return os.path.join(history_dir, str(year), f"{storage_name}-{year}-{month:02d}.json")


def add_months(year, month, delta):
    """Return (year, month) shifted by delta months."""
    index = year * 12 + (month - 1) + delta
    return index // 12, index % 12 + 1


def months_between(start, end):
    """Yield every (year, month) from start up to and including end."""
    current = start
    while current <= end:
        yield current
        current = add_months(current[0], current[1], 1)


def completed_through(target, today=None):
    """Return the newest month that may be offered in the period filter.

    Only months that are fully over are offered: the running month is covered
    by the recent view instead. A target in the past is complete itself; a
    target in the future must not turn the running month into a historical one.
    """
    current = today if today is not None else date.today()
    if target < (current.year, current.month):
        return target
    return add_months(current.year, current.month, -1)


def update_periods(periods_path, through, dry_run=False):
    """Add completed months that periods.json does not offer yet.

    Months are added oldest first, so the monthly block stays contiguous even
    when a run has been missing for a while. New entries go before the existing
    monthly block, newest first, which is the order the frontend already uses.

    Returns the added month keys, or the keys that would be added with dry_run.
    """
    try:
        with open(periods_path, "r", encoding="utf-8") as f:
            configuration = json.load(f)
    except FileNotFoundError:
        print(f"Periods: {periods_path} not found, nothing to update")
        return []
    except (OSError, ValueError) as error:
        print(f"WARNING: cannot read {periods_path}: {error}; left untouched")
        return []

    periods = configuration.get("periods") if isinstance(configuration, dict) else None
    if not isinstance(periods, list):
        print(f"WARNING: {periods_path} has no periods array; left untouched")
        return []

    historical = []
    for index, period in enumerate(periods):
        key = period.get("key") if isinstance(period, dict) else None
        match = HISTORICAL_PERIOD.fullmatch(key) if isinstance(key, str) else None
        if match:
            historical.append((index, int(match.group(1)), int(match.group(2))))
    if not historical:
        print(f"WARNING: {periods_path} has no monthly periods; left untouched")
        return []

    # Inserting every new month at the same index keeps the block descending.
    insert_at = historical[0][0]
    latest = max((year, month) for _, year, month in historical)
    if latest >= through:
        return []

    added = []
    for year, month in months_between(add_months(latest[0], latest[1], 1), through):
        periods.insert(
            insert_at,
            {"key": f"{year}-{month:02d}", "val": f"{DUTCH_MONTHS[month - 1].capitalize()} {year}"},
        )
        added.append(f"{year}-{month:02d}")

    if dry_run:
        print(f"Periods: would add {', '.join(added)} (dry run)")
        return added

    content = json.dumps(configuration, ensure_ascii=False, indent=4) + "\n"
    try:
        write_atomic(periods_path, content)
    except OSError as error:
        print(f"WARNING: cannot write {periods_path}: {error}; left untouched")
        return []
    print(f"Periods: added {', '.join(added)}")
    return added


def load_existing(filepath):
    """Read an existing history file.

    Returns (content, publications). Both are None when the file does not exist;
    publications is None when the file cannot be parsed, which makes the caller
    treat the month as unknown.
    """
    try:
        with open(filepath, "r", encoding="utf-8", newline="") as f:
            content = f.read()
    except FileNotFoundError:
        return None, None
    try:
        return content, [normalize(pub) for pub in json.loads(content)["publications"]]
    except Exception:  # noqa: BLE001 - a corrupt file must not stop the run
        print(f"  WARNING: could not parse {os.path.basename(filepath)}, treating the month as unknown")
        return content, None


def find_resume(history_dir, storage_name, target, lookback_months, overlap_days):
    """Find the date to resume from, based on the most recent file on disk.

    Walks back from the target month until a file with publications is found,
    at most lookback_months. Returns (start_date, source) where start_date is
    None when nothing usable was found and the whole target month must be
    fetched. The last known day is always requested again (minus the overlap),
    because that day may have been captured halfway through.
    """
    for offset in range(0, lookback_months + 1):
        year, month = add_months(target[0], target[1], -offset)
        _, publications = load_existing(history_path(history_dir, storage_name, year, month))
        if not publications:
            continue
        try:
            latest = date.fromisoformat(max(pub["date"] for pub in publications))
        except ValueError:
            continue
        start = latest - timedelta(days=overlap_days)
        # Never skip past today: a future-dated publication must not move the
        # window beyond the current day.
        today = date.today()
        if today <= date(target[0], target[1], calendar.monthrange(*target)[1]):
            start = min(start, today - timedelta(days=overlap_days))
        first_of_target = date(target[0], target[1], 1)
        if start <= first_of_target and (year, month) == target:
            return None, f"{year}-{month:02d}"
        return start.isoformat(), f"{year}-{month:02d}"
    return None, None


def setup_locale(require):
    """Activate Dutch collation, so the sort order matches the existing files."""
    for name in ("nl_NL.UTF-8", "nl_NL.utf8", "Dutch_Netherlands.1252"):
        try:
            locale.setlocale(locale.LC_COLLATE, name)
            print(f"Collation: {name}")
            return True
        except locale.Error:
            continue
    message = (
        "Dutch locale not available. The sort order will differ from the existing "
        "history files, which produces spurious full-file diffs. On Ubuntu: "
        "sudo locale-gen nl_NL.UTF-8"
    )
    if require:
        print(f"ERROR: {message}")
        return False
    print(f"WARNING: {message}")
    return True


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------


def get_period(args, storage_name, target):
    """Return the first day to request for a location, and a description of the period for the log."""
    if not args.full:
        # Resume from the most recent publication on disk, in whichever month that turns out to be.
        start_date, source_month = find_resume(args.history_dir, storage_name, target, args.lookback_months, args.overlap_days)
        if start_date is not None:
            return start_date, f"from {start_date}" + (f" (last seen in {source_month})" if source_month else "")
    # Only when nothing is found is the whole target month requested.
    return f"{target[0]}-{target[1]:02d}-01", "whole target month"


def fetch_other_bodies(locations, start_date, end_date, limiter, warnings):
    """Fetch the publications of all other bodies. Returns ({province: publications}, success)."""
    try:
        boundaries = load_boundaries(locations)
    except (OSError, ValueError, KeyError) as error:
        print(f"  FAILED: {OTHER_BODIES}: cannot read the boundaries: {error}")
        return {}, False
    publications, success = fetch_publications(OTHER_BODIES, None, start_date, end_date, limiter, warnings, OTHER_BODIES)
    if not success:
        return {}, False
    by_province = split_by_province(publications, boundaries)
    used = sum(len(pubs) for pubs in by_province.values())
    print(f"Other bodies from {start_date}: {used} of {len(publications)} publications have a location in a province")
    for line in summarize_bodies(publications, by_province):
        print(f"  {line}")
    print()
    return by_province, True


def process(args, locations, limiter):
    """Fetch every location up to and including the target month.

    Returns (written, unchanged, skipped, failed), counted per file.
    """
    target = (args.year, args.month)
    last_day = calendar.monthrange(*target)[1]
    end_date = f"{args.year}-{args.month:02d}-{last_day}"

    if args.municipality:
        if args.municipality not in locations:
            print(f"ERROR: unknown location '{args.municipality}'")
            return [], [], [], [args.municipality]
        keys = [args.municipality]
    else:
        keys = list(locations.keys())

    # Group by storage name: merged municipalities can map several source names
    # onto one file when the requested year predates the merger. See
    # build_sources for how the names are turned into queries.
    targets = {}
    provinces = {}
    location_types = {}
    for key in keys:
        data = locations[key]
        storage_name = get_storage_name(key, data)
        lookup_name = get_lookup_name(key, data)
        creators = data.get("creators")
        location_types[storage_name] = data.get("type", "gemeente")
        if location_types[storage_name] == "provincie":
            provinces[storage_name] = key
        names = get_names(data, lookup_name, args.year)
        targets.setdefault(storage_name, []).extend(build_sources(names, lookup_name, creators))

    written = []
    unchanged = []
    skipped = []
    failed = []
    warnings = set()

    # One request for the entire country, from the province that is the furthest behind.
    other_publications, other_success = {}, True
    if provinces:
        other_start = min(get_period(args, storage_name, target)[0] for storage_name in provinces)
        other_publications, other_success = fetch_other_bodies(locations, other_start, end_date, limiter, warnings)

    total = len(targets)
    for index, storage_name in enumerate(sorted(targets), start=1):
        sources = targets[storage_name]

        start_date, period = get_period(args, storage_name, target)

        publications = []
        # A province without its other bodies would move its resume point past them, so it fails as well.
        ok = other_success or storage_name not in provinces
        for label, creators in sources if ok else []:
            pubs, success = fetch_publications(
                label, creators, start_date, end_date, limiter, warnings, location_types[storage_name]
            )
            if not success:
                ok = False
                break
            publications.extend(pubs)
        if storage_name in provinces:
            publications.extend(pub for pub in other_publications.get(provinces[storage_name], []) if pub["date"][:10] >= start_date)

        if not ok:
            failed.append(storage_name)
            print(f"[{index}/{total}] {storage_name}: FAILED, existing files left untouched")
            continue

        # Split the result over the months it covers and write each of them.
        fetched = {}
        for pub in publications:
            fetched.setdefault(pub["date"][:7], []).append(pub)

        first_month = (int(start_date[:4]), int(start_date[5:7]))
        results = []
        for year, month in months_between(first_month, target):
            month_str = f"{year}-{month:02d}"
            filepath = history_path(args.history_dir, storage_name, year, month)
            existing_content, existing_pubs = load_existing(filepath)
            fresh = fetched.get(month_str, [])

            # A month that is only partially covered may only be written when its
            # existing content is known, otherwise the untouched days would be
            # dropped. The first month is partial unless the window starts on the 1st.
            is_partial = (year, month) == first_month and int(start_date[8:10]) > 1
            if is_partial and existing_pubs is None:
                if fresh:
                    skipped.append(f"{storage_name} {month_str}")
                    print(
                        f"[{index}/{total}] {storage_name} {month_str}: SKIPPED, "
                        f"{len(fresh)} records fetched but the existing file is missing or unreadable"
                    )
                continue

            merged = deduplicate([normalize(pub) for pub in fresh + (existing_pubs or [])])
            # Compare content before the date suffix and the sort are applied, so
            # the comparison is independent of the collation of this machine.
            merged_signature = signature(merged)
            existing_signature = None if existing_pubs is None else signature(existing_pubs)
            for pub in merged:
                pub["date"] = pub["date"] + DATE_SUFFIX
            merged.sort(key=sort_key)
            content = render(merged)
            results.append(
                (month_str, filepath, content, merged, existing_content, existing_pubs, merged_signature, existing_signature, len(fresh))
            )

        for (
            month_str,
            filepath,
            content,
            merged,
            existing_content,
            existing_pubs,
            merged_signature,
            existing_signature,
            fresh_count,
        ) in results:
            label = f"[{index}/{total}] {storage_name} {month_str}"
            detail = f"{len(merged)} records ({fresh_count} fetched, {period})"

            if merged_signature == existing_signature:
                unchanged.append(f"{storage_name} {month_str}")
                # The bytes may still differ when the file was written on a platform
                # with a different collation. Rewriting it would be pure churn.
                suffix = " (sort order differs)" if existing_content != content else ""
                print(f"{label}: {detail}, unchanged{suffix}")
                continue

            if existing_pubs is not None and not args.allow_shrink and len(merged) < len(existing_pubs):
                skipped.append(f"{storage_name} {month_str}")
                print(
                    f"{label}: SKIPPED, would drop from {len(existing_pubs)} to "
                    f"{len(merged)} records (use --allow-shrink to override)"
                )
                continue

            if args.dry_run:
                written.append(f"{storage_name} {month_str}")
                print(f"{label}: {detail}, would write (dry run)")
                continue

            write_atomic(filepath, content)
            written.append(f"{storage_name} {month_str}")
            print(f"{label}: {detail}, written")

    for warning in sorted(warnings):
        print(f"WARNING: {warning}")

    return written, unchanged, skipped, failed


def main():
    parser = argparse.ArgumentParser(description="Fetch bekendmakingen from the SRU API into history JSON files")
    now = datetime.now()
    parser.add_argument("--year", type=int, default=now.year, help="Target year (default: current)")
    parser.add_argument("--month", type=int, default=now.month, help="Target month (default: current)")
    parser.add_argument(
        "--location",
        "--municipality",
        dest="municipality",
        type=str,
        default=None,
        help="Fetch a single location (key name)",
    )
    parser.add_argument(
        "--history-dir",
        type=str,
        default=None,
        help="History root, with a subdirectory per year (default: the history directory of this repository)",
    )
    parser.add_argument(
        "--locations",
        "--municipalities",
        dest="locations",
        type=str,
        default=None,
        help=f"Path or URL of locations.json (default: the local file, else {LOCATIONS_URL})",
    )
    parser.add_argument(
        "--periods",
        type=str,
        default=None,
        help="periods.json to keep in step with completed months (default: next to the history directory)",
    )
    parser.add_argument("--dry-run", action="store_true", help="Report what would change, write nothing")
    parser.add_argument("--full", action="store_true", help="Request the whole target month, ignoring existing files")
    parser.add_argument(
        "--overlap-days",
        type=int,
        default=1,
        help="Days before the most recent known publication to request again (default: 1)",
    )
    parser.add_argument(
        "--lookback-months",
        type=int,
        default=2,
        help="Months before the target month to search for the most recent file (default: 2)",
    )
    parser.add_argument("--allow-shrink", action="store_true", help="Allow overwriting a file with fewer records")
    parser.add_argument("--require-locale", action="store_true", help="Fail when Dutch collation is unavailable")
    parser.add_argument(
        "--max-failures",
        type=int,
        default=0,
        help="Exit code 1 when more locations than this fail (default: 0)",
    )
    args = parser.parse_args()

    if not 1 <= args.month <= 12:
        print(f"ERROR: month must be 1-12, got {args.month}")
        return 2
    if args.overlap_days < 0:
        print(f"ERROR: --overlap-days must be 0 or higher, got {args.overlap_days}")
        return 2
    if args.lookback_months < 0:
        print(f"ERROR: --lookback-months must be 0 or higher, got {args.lookback_months}")
        return 2

    if args.history_dir is None:
        args.history_dir = os.path.join(REPO_ROOT, "history")
    if args.periods is None:
        args.periods = os.path.join(os.path.dirname(os.path.abspath(args.history_dir)), "periods.json")
    if args.locations is None:
        local = os.path.join(REPO_ROOT, "locations.json")
        args.locations = local if os.path.exists(local) else LOCATIONS_URL

    if not setup_locale(args.require_locale):
        return 2

    locations = load_locations(args.locations)
    limiter = RateLimiter(RATE_BUCKET_CAPACITY, RATE_REFILL_PER_SEC)

    started = time.monotonic()
    print(
        f"Target {args.year}-{args.month:02d} for {len(locations)} locations in {args.history_dir}, "
        f"resuming per location from its most recent file\n"
    )
    written, unchanged, skipped, failed = process(args, locations, limiter)
    elapsed = math.floor(time.monotonic() - started)

    # A targeted repair is not a scheduled archive update, so leave the period
    # filter alone.
    if args.municipality is None:
        update_periods(
            args.periods,
            completed_through((args.year, args.month)),
            dry_run=args.dry_run,
        )

    print(f"\nDone in {elapsed // 60}m {elapsed % 60}s.")
    print(f"  Written:   {len(written)} file(s){' (dry run)' if args.dry_run else ''}")
    print(f"  Unchanged: {len(unchanged)}")
    print(f"  Skipped:   {len(skipped)}")
    print(f"  Failed:    {len(failed)}")

    if skipped:
        print("\n  SKIPPED:")
        for name in skipped:
            print(f"    - {name}")
    if failed:
        print(f"\n  FAILED ({len(failed)}):")
        for name in failed:
            print(f"    - {name}")

    if len(failed) > args.max_failures:
        print(f"\nERROR: {len(failed)} locations failed, which exceeds --max-failures {args.max_failures}.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
