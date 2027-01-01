"""Offline regression fixtures for SRU errors and genuine empty results."""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import unquote

import fetch_history


EMPTY_RESPONSE = """<srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/">
  <srw:numberOfRecords>0</srw:numberOfRecords>
</srw:searchRetrieveResponse>"""

RECORD = """<srw:record><srw:recordData><gzd xmlns="urn:overheid:gzd">
  <available>2026-11-10</available><title>Vergunning café</title><type>vergunning</type>
  <enrichedData><preferredUrl>https://zoek.officielebekendmakingen.nl/gmb-2026-1.html</preferredUrl></enrichedData>
</gzd></srw:recordData></srw:record>"""

RECORD_RESPONSE = EMPTY_RESPONSE.replace(
    "<srw:numberOfRecords>0</srw:numberOfRecords>",
    "<srw:numberOfRecords>1</srw:numberOfRecords><srw:records>" + RECORD + "</srw:records>",
)

DIAGNOSTIC_RESPONSE = """<srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/"
    xmlns:diag="http://www.loc.gov/zing/srw/diagnostic/">
  <srw:diagnostics><diag:diagnostic>
    <diag:uri>info:srw/diagnostic/1/16</diag:uri>
    <diag:message>Unsupported index</diag:message><diag:details>dt.invalid</diag:details>
  </diag:diagnostic></srw:diagnostics>
</srw:searchRetrieveResponse>"""


class Response(io.BytesIO):
    status = 200

    def __init__(self, xml):
        super().__init__(xml.encode("utf-8"))


class SruParsingTests(unittest.TestCase):
    def parse(self, xml):
        return fetch_history.parse_publications(xml, "2026-11-01", set())

    def test_accepts_genuine_empty_response_with_or_without_records_container(self):
        self.assertEqual(self.parse(EMPTY_RESPONSE), ([], 0, None))
        self.assertEqual(self.parse(EMPTY_RESPONSE.replace(
            "</srw:searchRetrieveResponse>", "<srw:records/></srw:searchRetrieveResponse>",
        )), ([], 0, None))

    def test_decodes_html_references_left_in_title_and_description(self):
        cases = {
            "Jansen &amp;amp; Zn.": "Jansen & Zn.",
            "Jansen &amp;amp;amp; Zn.": "Jansen & Zn.",
            "Amp&amp;#232;reweg": "Ampèreweg",
            "parti&amp;#xEB;le": "partiële",
            "&amp;lt;50MW": "<50MW",
            "Meze&amp;Mangal;": "Meze&Mangal;",
            "B&amp;B &amp;notaris": "B&B &notaris",
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                pubs, _, _ = self.parse(RECORD_RESPONSE.replace("Vergunning café", source))
                self.assertEqual((pubs[0]["title"], pubs[0]["description"]), (expected, expected))

    def test_cleans_invisible_characters_tabs_and_line_breaks(self):
        cases = {
            "Dorpsstra\u00adat 43": "Dorpsstraat 43",
            "Gemeente Nuenen\u200b, melding": "Gemeente Nuenen, melding",
            "\u200eVerkeersbesluit": "Verkeersbesluit",
            "Markt\u2060 1": "Markt 1",
            "voor\thet bouwen": "voor het bouwen",
            "Garderen. \r\n\r\nEr is": "Garderen. Er is",
            "te Eersel \u200b": "te Eersel",
            "B&amp;amp;B\u00ad&amp;#9;1": "B&B 1",
            "Curaçao  2": "Curaçao  2",
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                pubs, _, _ = self.parse(RECORD_RESPONSE.replace("Vergunning café", source))
                self.assertEqual((pubs[0]["title"], pubs[0]["description"]), (expected, expected))

    def test_title_with_only_invisible_characters_falls_back(self):
        pubs, _, _ = self.parse(RECORD_RESPONSE.replace("Vergunning café", "\u200b"))
        self.assertEqual((pubs[0]["title"], pubs[0]["description"]), (pubs[0]["type"], "-"))

    def test_parses_records_and_response_level_metadata(self):
        xml = RECORD_RESPONSE.replace("<available>", "<numberOfRecords>999</numberOfRecords><available>")
        pubs, total, next_pos = self.parse(xml)
        self.assertEqual(total, 1)
        self.assertIsNone(next_pos)
        self.assertEqual(len(pubs), 1)
        self.assertEqual(pubs[0]["title"], "Vergunning café")
        self.assertEqual(pubs[0]["date"], "2026-11-10")

    def test_response_deadline_is_only_stored_when_valid(self):
        def parse_deadline(value):
            field = f"<datumEindeReactietermijn>{value}</datumEindeReactietermijn>"
            return fetch_history.normalize(self.parse(RECORD_RESPONSE.replace("<available>", field + "<available>"))[0][0])

        pub = parse_deadline("2026-12-22")
        self.assertEqual(pub["responseDeadline"], "2026-12-22")
        self.assertEqual(list(pub), [*fetch_history.FIELDS, "responseDeadline"])
        self.assertEqual(list(parse_deadline("onbekend")), list(fetch_history.FIELDS))
        self.assertNotIn("responseDeadline", self.parse(RECORD_RESPONSE)[0][0])

    def test_permanent_diagnostic_preserves_uri_message_and_details(self):
        with self.assertRaises(fetch_history.SruResponseError) as raised:
            self.parse(DIAGNOSTIC_RESPONSE)
        self.assertFalse(raised.exception.retryable)
        for text in ("info:srw/diagnostic/1/16", "Unsupported index", "dt.invalid"):
            self.assertIn(text, str(raised.exception))

    def test_detects_record_level_diagnostic_even_with_valid_records(self):
        diagnostic_record = """<srw:record><srw:recordData>
          <diagnostic xmlns="http://www.loc.gov/zing/srw/diagnostic/">
            <uri>info:srw/diagnostic/1/64</uri><message>Record temporarily unavailable</message>
          </diagnostic></srw:recordData></srw:record>"""
        xml = RECORD_RESPONSE.replace("</srw:records>", diagnostic_record + "</srw:records>")
        with self.assertRaises(fetch_history.SruResponseError) as raised:
            self.parse(xml)
        self.assertTrue(raised.exception.retryable)

    def test_rejects_missing_negative_malformed_or_duplicate_count(self):
        field = "<srw:numberOfRecords>0</srw:numberOfRecords>"
        for replacement in ("", field + field, "<srw:numberOfRecords/>",
                            "<srw:numberOfRecords>-1</srw:numberOfRecords>",
                            "<srw:numberOfRecords>unknown</srw:numberOfRecords>"):
            with self.subTest(replacement=replacement), self.assertRaises(fetch_history.SruResponseError):
                self.parse(EMPTY_RESPONSE.replace(field, replacement))

    def test_rejects_inconsistent_counts_and_empty_pages_with_a_next_position(self):
        responses = (
            EMPTY_RESPONSE.replace(">0<", ">1<"),
            RECORD_RESPONSE.replace(">1<", ">0<"),
            EMPTY_RESPONSE.replace("</srw:searchRetrieveResponse>",
                                   "<srw:nextRecordPosition>2</srw:nextRecordPosition></srw:searchRetrieveResponse>"),
        )
        for xml in responses:
            with self.subTest(xml=xml), self.assertRaises(fetch_history.SruResponseError):
                self.parse(xml)

    def test_rejects_invalid_next_positions(self):
        for value in ("0", "-1", "", "unknown"):
            xml = RECORD_RESPONSE.replace(
                "</srw:searchRetrieveResponse>",
                f"<srw:nextRecordPosition>{value}</srw:nextRecordPosition></srw:searchRetrieveResponse>",
            )
            with self.subTest(value=value), self.assertRaises(fetch_history.SruResponseError):
                self.parse(xml)

    def test_rejects_unexpected_xml_root(self):
        for xml in ("<html/>", "<record/>", "<unrelated><numberOfRecords>0</numberOfRecords></unrelated>"):
            with self.subTest(xml=xml), self.assertRaises(fetch_history.SruResponseError):
                self.parse(xml)

    def test_missing_publication_data_fails_instead_of_skipping_the_record(self):
        missing_record = """<srw:record><srw:recordIdentifier>gmb-missing</srw:recordIdentifier>
          <srw:recordData/></srw:record>"""
        xml = RECORD_RESPONSE.replace("</srw:records>", missing_record + "</srw:records>")
        with self.assertRaises(fetch_history.SruResponseError) as raised:
            self.parse(xml)
        self.assertFalse(raised.exception.retryable)
        self.assertIn("gmb-missing", str(raised.exception))
        self.assertIn("missing gzd", str(raised.exception))

    def test_unexpected_record_parser_error_fails_with_record_identifier(self):
        xml = RECORD_RESPONSE.replace("<available>", "<identifier>gmb-broken</identifier><available>")
        with patch.object(fetch_history, "get_title", side_effect=RuntimeError("unexpected record format")):
            with self.assertRaises(fetch_history.SruResponseError) as raised:
                self.parse(xml)
        self.assertFalse(raised.exception.retryable)
        self.assertIn("gmb-broken", str(raised.exception))
        self.assertIsInstance(raised.exception.__cause__, RuntimeError)

    def test_bad_coordinate_preserves_publication_and_other_geometries(self):
        bad_geometry = """<gebiedsmarkering><Punt>
          <geometrie>POINT(not-a-number  463000)</geometrie>
        </Punt></gebiedsmarkering>"""
        good_geometry = """<gebiedsmarkering><Punt>
          <geometrie>POINT(155000  463000)</geometrie>
        </Punt></gebiedsmarkering>"""
        for geometries in (bad_geometry, bad_geometry + good_geometry, good_geometry + bad_geometry):
            xml = RECORD_RESPONSE.replace("<available>", "<identifier>gmb-location</identifier>" + geometries + "<available>")
            warnings = set()
            with self.subTest(geometries=geometries):
                pubs, total, next_pos = fetch_history.parse_publications(xml, "2026-11-01", warnings)
                self.assertEqual(len(pubs), 1)
                self.assertEqual(pubs[0]["title"], "Vergunning café")
                self.assertEqual(total, 1)
                self.assertIsNone(next_pos)
                expected_location = ["52.15517 5.387206"] if good_geometry in geometries else []
                self.assertEqual(pubs[0]["location"], expected_location)
                self.assertEqual(len(warnings), 1)
                warning = next(iter(warnings))
                self.assertIn("gmb-location", warning)
                self.assertIn("publication retained", warning)

    def test_partial_geometry_keeps_coordinates_parsed_before_the_error(self):
        geometry = """<gebiedsmarkering><Vlak><geometrie>
          POLYGON((155000 463000, invalid 463000))
        </geometrie></Vlak></gebiedsmarkering>"""
        # Legacy geometries are handled as Punt, including legacy polygons.
        geometry = geometry.replace("Vlak", "Punt")
        xml = RECORD_RESPONSE.replace("<available>", geometry + "<available>")
        warnings = set()
        pubs, _, _ = fetch_history.parse_publications(xml, "2026-11-01", warnings)
        self.assertEqual(pubs[0]["location"], ["52.15517 5.387206"])
        self.assertEqual(len(warnings), 1)

    def test_every_segment_of_an_area_is_kept(self):
        # gmb-2026-573197 (Schiermonnikoog): one road, three segments.
        segments = (
            "LINESTRING(6.1623977 53.47865,6.1621905 53.478849,6.1616761 53.478727)",
            "LINESTRING(6.1616761 53.478727,6.1623977 53.47865)",
            "LINESTRING(6.1610737 53.478731,6.1616761 53.478727)",
        )
        areas = "".join(f"<locatiegebied>{segment}</locatiegebied>" for segment in segments)
        for tag in ("Weg", "Vlak"):
            geometry = f"<gebiedsmarkering><{tag}>{areas}</{tag}></gebiedsmarkering>"
            with self.subTest(tag=tag):
                pubs, _, _ = self.parse(RECORD_RESPONSE.replace("<available>", geometry + "<available>"))
                self.assertEqual(
                    pubs[0]["location"],
                    ["53.47865 6.1623977", "53.478849 6.1621905", "53.478727 6.1616761", "53.478731 6.1610737"],
                )

    def test_point_with_other_whitespace(self):
        # The spacing of prb-2026-8033
        for point in ("POINT(155000  463000)", "POINT(155000 463000)", "POINT (155000 463000\n        )"):
            geometry = f"<gebiedsmarkering><Punt><geometrie>{point}</geometrie></Punt></gebiedsmarkering>"
            with self.subTest(point=point):
                pubs, _, _ = self.parse(RECORD_RESPONSE.replace("<available>", geometry + "<available>"))
                self.assertEqual(pubs[0]["location"], ["52.15517 5.387206"])

    def test_hectometre_post_is_a_location(self):
        # prb-2026-22255 (N338 in Lathum)
        geometry = """<gebiedsmarkering><Hectometerpaal>
          <geometrie>POINT(197557.174 443703.596)</geometrie>
          <locatiepunt>51.9801054800726 6.00665240922127</locatiepunt>
          <locatiegebied>51.980105,6.0066524</locatiegebied>
        </Hectometerpaal></gebiedsmarkering>"""
        pubs, _, _ = self.parse(RECORD_RESPONSE.replace("<available>", geometry + "<available>"))
        self.assertEqual(pubs[0]["location"], ["51.9801054800726 6.00665240922127"])

    def test_swapped_rijksdriehoek_coordinates_are_corrected(self):
        # gmb-2014-298 (Reitsum): the source has y before x, in both notations.
        point = "<geometrie>POINT(592148 191148)</geometrie>"
        converted = "<locatiepunt>49.5507581270393 11.4302934810173</locatiepunt>"
        for content in (point, point + converted):
            geometry = f"<gebiedsmarkering><Punt>{content}</Punt></gebiedsmarkering>"
            with self.subTest(content=content):
                pubs, _, _ = self.parse(RECORD_RESPONSE.replace("<available>", geometry + "<available>"))
                lat, lng = map(float, pubs[0]["location"][0].split())
                self.assertAlmostEqual(lat, 53.31456, places=4)
                self.assertAlmostEqual(lng, 5.92958, places=4)

    def test_every_swapped_point_in_the_netherlands_is_recognised(self):
        for x in range(10000, 285001, 25000):
            for y in range(305000, 620001, 15000):
                with self.subTest(x=x, y=y):
                    lat, lng = fetch_history.convert_rijksdriehoek(x, y)
                    swapped_lat, swapped_lng = fetch_history.convert_rijksdriehoek(y, x)
                    corrected = fetch_history.correct_swapped_coordinate(f"{swapped_lat} {swapped_lng}")
                    corrected_lat, corrected_lng = map(float, corrected.split())
                    self.assertAlmostEqual(corrected_lat, lat, places=9)
                    self.assertAlmostEqual(corrected_lng, lng, places=9)
                    self.assertEqual(fetch_history.correct_swapped_coordinate(f"{lat} {lng}"), f"{lat} {lng}")

    def test_other_coordinates_are_left_alone(self):
        # Correct, zero, just across the border, wrong in another way, and unparseable.
        for coordinate in (
            "50.7539 6.0208",
            "47.9747674833962 3.31354236531077",
            "53.0604375857957 7.45220870152332",
            "51.7156617803239 8.19382294259415",
            "500154.988652812 2546375.35026933",
            "nan nan",
            "52.1",
            "",
        ):
            with self.subTest(coordinate=coordinate):
                self.assertEqual(fetch_history.correct_swapped_coordinate(coordinate), coordinate)

    def test_unexpected_geometry_error_is_not_treated_as_a_bad_coordinate(self):
        geometry = "<gebiedsmarkering><Punt><geometrie>POINT(155000  463000)</geometrie></Punt></gebiedsmarkering>"
        xml = RECORD_RESPONSE.replace("<available>", geometry + "<available>")
        with patch.object(fetch_history, "process_coordinate", side_effect=RuntimeError("programming error")):
            with self.assertRaises(fetch_history.SruResponseError) as raised:
                self.parse(xml)
        self.assertFalse(raised.exception.retryable)


class SruFetchTests(unittest.TestCase):
    def fetch(self):
        return fetch_history.fetch_publications("Hoorn", "Hoorn", "2026-11-01", "2026-11-30", Mock(), set())

    def test_permanent_diagnostic_fails_without_retrying(self):
        with patch.object(fetch_history, "urlopen", return_value=Response(DIAGNOSTIC_RESPONSE)) as request, \
                patch.object(fetch_history.time, "sleep") as sleep, redirect_stdout(io.StringIO()):
            self.assertEqual(self.fetch(), ([], False))
        request.assert_called_once()
        sleep.assert_not_called()

    def test_temporary_diagnostic_retries_and_can_recover(self):
        transient = DIAGNOSTIC_RESPONSE.replace("/1/16", "/1/2")
        with patch.object(fetch_history, "urlopen", side_effect=[Response(transient), Response(RECORD_RESPONSE)]) as request, \
                patch.object(fetch_history.time, "sleep") as sleep, redirect_stdout(io.StringIO()):
            pubs, success = self.fetch()
        self.assertTrue(success)
        self.assertEqual(len(pubs), 1)
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once()

    def test_protocol_error_retries_are_bounded(self):
        with patch.object(fetch_history, "urlopen", side_effect=lambda *args, **kwargs: Response("<html/>")) as request, \
                patch.object(fetch_history, "MAX_RETRIES", 2), \
                patch.object(fetch_history.time, "sleep") as sleep, redirect_stdout(io.StringIO()):
            self.assertEqual(self.fetch(), ([], False))
        self.assertEqual(request.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_later_page_error_preserves_existing_files_and_does_not_create_missing_month(self):
        first_page = RECORD_RESPONSE.replace(
            "</srw:searchRetrieveResponse>",
            "<srw:nextRecordPosition>2</srw:nextRecordPosition></srw:searchRetrieveResponse>",
        ).replace(">1<", ">2<")
        for has_existing in (True, False):
            with self.subTest(has_existing=has_existing), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "2026" / "hoorn-2026-11.json"
                original = b'{"publications":[]}'
                if has_existing:
                    path.parent.mkdir()
                    path.write_bytes(original)
                args = SimpleNamespace(year=2026, month=11, municipality="Hoorn", history_dir=directory, full=True)
                with patch.object(fetch_history, "urlopen", side_effect=[Response(first_page), Response(DIAGNOSTIC_RESPONSE)]) as request, \
                        patch.object(fetch_history.time, "sleep") as sleep, redirect_stdout(io.StringIO()):
                    result = fetch_history.process(args, {"Hoorn": {}}, Mock())
                self.assertEqual(result, ([], [], [], ["hoorn"]))
                self.assertEqual(request.call_count, 2)
                sleep.assert_not_called()
                if has_existing:
                    self.assertEqual(path.read_bytes(), original)
                else:
                    self.assertFalse(path.exists())

    def test_unparseable_record_does_not_advance_resume_point_or_update_other_months(self):
        first_page = RECORD_RESPONSE.replace(
            "</srw:searchRetrieveResponse>",
            "<srw:nextRecordPosition>2</srw:nextRecordPosition></srw:searchRetrieveResponse>",
        ).replace(">1<", ">2<")
        missing_record = "<srw:record><srw:recordIdentifier>gmb-broken</srw:recordIdentifier><srw:recordData/></srw:record>"
        broken_page = RECORD_RESPONSE.replace(RECORD, missing_record)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "2026" / "hoorn-2026-10.json"
            path.parent.mkdir()
            original = fetch_history.render([{
                "date": "2026-10-30T00:00:00.000Z", "urlDoc": "", "urlApi": "", "type": "vergunning",
                "title": "Bestaande publicatie", "description": "", "location": [],
            }]).encode("utf-8")
            path.write_bytes(original)
            resume_before = fetch_history.find_resume(directory, "hoorn", (2026, 11), 2, 1)
            args = SimpleNamespace(
                year=2026, month=11, municipality="Hoorn", history_dir=directory,
                full=False, lookback_months=2, overlap_days=1,
            )
            output = io.StringIO()
            with patch.object(fetch_history, "urlopen", side_effect=[Response(first_page), Response(broken_page)]) as request, \
                    patch.object(fetch_history.time, "sleep") as sleep, redirect_stdout(output):
                result = fetch_history.process(args, {"Hoorn": {}}, Mock())
            self.assertEqual(result, ([], [], [], ["hoorn"]))
            self.assertEqual(path.read_bytes(), original)
            self.assertFalse((path.parent / "hoorn-2026-11.json").exists())
            self.assertEqual(fetch_history.find_resume(directory, "hoorn", (2026, 11), 2, 1), resume_before)
            self.assertEqual(request.call_count, 2)
            sleep.assert_not_called()
            self.assertIn("gmb-broken", output.getvalue())


class GetNamesTests(unittest.TestCase):
    """Which names are queried in which year around a merger."""

    DATA = {"origin": {"year": 2022, "municipalities": ["Amsterdam", "Weesp"]}}

    def test_without_origin_only_the_own_name(self):
        self.assertEqual(fetch_history.get_names({}, "Utrecht", 2026), ["Utrecht"])

    def test_before_the_transition_only_the_predecessors(self):
        self.assertEqual(fetch_history.get_names(self.DATA, "Amsterdam", 2020), ["Amsterdam", "Weesp"])

    def test_within_the_transition_predecessors_and_own_name(self):
        for year in (2021, 2022, 2023):
            self.assertEqual(fetch_history.get_names(self.DATA, "Amsterdam", year), ["Amsterdam", "Weesp"])

    def test_new_name_is_added_within_the_transition(self):
        data = {"origin": {"year": 2015, "municipalities": ["Gaasterlân-Sleat", "Lemsterland", "Skarsterlân"]}}
        self.assertEqual(
            fetch_history.get_names(data, "De Fryske Marren", 2014),
            ["Gaasterlân-Sleat", "Lemsterland", "Skarsterlân", "De Fryske Marren"],
        )
        self.assertEqual(fetch_history.get_names(data, "De Fryske Marren", 2013), ["Gaasterlân-Sleat", "Lemsterland", "Skarsterlân"])

    def test_after_the_transition_only_the_own_name(self):
        self.assertEqual(fetch_history.get_names(self.DATA, "Amsterdam", 2024), ["Amsterdam"])


class BuildSourcesTests(unittest.TestCase):
    """Which names are queried, and whether partially or exactly."""

    def test_without_creators_every_name_is_a_partial_match(self):
        self.assertEqual(
            fetch_history.build_sources(["Amsterdam", "Weesp"], "Amsterdam", None),
            [("Amsterdam", "Amsterdam"), ("Weesp", "Weesp")],
        )

    def test_creators_replace_the_own_name(self):
        creators = ["Bergen (L)", "Bergen (Li)"]
        self.assertEqual(fetch_history.build_sources(["Bergen"], "Bergen", creators), [("Bergen", creators)])

    def test_origin_names_in_creators_are_covered_by_one_exact_query(self):
        names = ["'s-Graveland", "Hilversum", "Loosdrecht", "Nederhorst den Berg", "Wijdemeren"]
        creators = ["Hilversum", "Wijdemeren", "Loosdrecht"]
        self.assertEqual(
            fetch_history.build_sources(names, "Hilversum", creators),
            [("'s-Graveland", "'s-Graveland"), ("Hilversum", creators), ("Nederhorst den Berg", "Nederhorst den Berg")],
        )

    def test_exact_query_is_kept_when_the_own_name_is_not_a_predecessor(self):
        creators = ["Nieuw", "Oud"]
        self.assertEqual(
            fetch_history.build_sources(["Oud", "Ander"], "Nieuw", creators),
            [("Nieuw", creators), ("Ander", "Ander")],
        )


class BuildUrlTests(unittest.TestCase):
    """The query itself."""

    def test_only_municipalities_are_requested(self):
        # "Zeeland" is a village in Maashorst, but as a creator it is the province, and it also partially
        # matches "Rechtbank Zeeland-West-Brabant". The name cannot separate them, only the type of organisation.
        data = {"origin": {"year": 2022, "municipalities": ["Landerd", "Schaijk", "Uden", "Zeeland"]}}
        names = fetch_history.get_names(data, "Maashorst", 2016)
        for _, creators in fetch_history.build_sources(names, "Maashorst", None):
            url = fetch_history.build_url(creators, "2016-05-01", "2016-05-31", 1, 500)
            self.assertIn(' AND w.organisatietype any "gemeente deelgemeente" ', unquote(url))

    def test_type_separates_province_from_municipality_of_the_same_name(self):
        for location_type in ("provincie", "waterschap"):
            url = unquote(fetch_history.build_url(["Utrecht"], "2026-11-01", "2026-11-30", 1, 500, location_type))
            self.assertIn(f' AND (dt.creator=="Utrecht") AND w.organisatietype=={location_type} sortBy ', url)


class LocationsTests(unittest.TestCase):
    """The real locations.json, as the workflow uses it."""

    @classmethod
    def setUpClass(cls):
        cls.locations = json.loads((Path(fetch_history.REPO_ROOT) / "locations.json").read_text(encoding="utf-8"))

    def test_file_names_are_unique(self):
        names = [fetch_history.get_storage_name(key, data) for key, data in self.locations.items()]
        self.assertEqual(len(set(names)), len(names))

    def test_every_type_can_be_queried(self):
        self.assertEqual({data["type"] for data in self.locations.values()}, set(fetch_history.ORGANISATION_CLAUSES))

    def test_provinces_and_water_boards_are_matched_exactly_in_one_query(self):
        # Also before a merger: every predecessor is one of the creators.
        for key, data in self.locations.items():
            if data["type"] != "gemeente":
                for year in range(2013, 2028):
                    names = fetch_history.get_names(data, key, year)
                    self.assertEqual(fetch_history.build_sources(names, key, data["creators"]), [(key, data["creators"])])

    def test_process_queries_the_tier_of_every_location_and_writes_its_own_file(self):
        keys = ("Utrecht", "Provincie Utrecht", "Waterschap Limburg")
        with tempfile.TemporaryDirectory() as directory:
            args = SimpleNamespace(
                year=2026, month=11, municipality=None, history_dir=directory, full=True, allow_shrink=False, dry_run=False
            )
            urls = []

            def respond(request, timeout):
                urls.append(unquote(request.full_url))
                return Response(RECORD_RESPONSE)

            with patch("fetch_history.urlopen", side_effect=respond), patch("fetch_history.time.sleep"), redirect_stdout(io.StringIO()):
                written, _, _, failed = fetch_history.process(args, {key: self.locations[key] for key in keys}, Mock())
            files = sorted(path.name for path in (Path(directory) / "2026").iterdir())
        self.assertEqual(failed, [])
        self.assertEqual(len(written), 3)
        self.assertEqual(files, ["provincie-utrecht-2026-11.json", "utrecht-2026-11.json", "waterschap-limburg-2026-11.json"])
        self.assertEqual(sum("AND w.organisatietype==provincie" in url for url in urls), 1)
        self.assertEqual(sum("AND w.organisatietype==waterschap" in url for url in urls), 1)
        self.assertEqual(sum('AND w.organisatietype any "gemeente deelgemeente"' in url for url in urls), 1)


# Only in the request for the other bodies.
OTHER_BODIES_QUERY = 'NOT w.organisatietype=="rechterlijke macht"'


def other_body_record(
    number, points, creator="Vervoerregio Amsterdam", day="2026-11-10", organisation="regionaal samenwerkingsorgaan", towns=()
):
    """A publication of another body, with its points as "lat lng" and the outlines of its towns."""
    geometries = "".join(f"<gebiedsmarkering><Punt><locatiepunt>{point}</locatiepunt></Punt></gebiedsmarkering>" for point in points)
    geometries += "".join(f"<gebiedsmarkering><Woonplaats><geometrie>{town}</geometrie></Woonplaats></gebiedsmarkering>" for town in towns)
    return f"""<srw:record><srw:recordData><gzd xmlns="urn:overheid:gzd">
      <creator>{creator}</creator><organisatietype>{organisation}</organisatietype>{geometries}
      <available>{day}</available><title>Vergunning {number}</title><type>vergunning</type>
      <enrichedData><preferredUrl>https://zoek.officielebekendmakingen.nl/bgr-2026-{number}.html</preferredUrl></enrichedData>
    </gzd></srw:recordData></srw:record>"""


def response_of(*records):
    return EMPTY_RESPONSE.replace(
        "<srw:numberOfRecords>0</srw:numberOfRecords>",
        f"<srw:numberOfRecords>{len(records)}</srw:numberOfRecords><srw:records>{''.join(records)}</srw:records>",
    )


class OtherBodyTests(unittest.TestCase):
    """Other bodies, such as Vervoerregio Amsterdam and the ministries, in the files of the provinces."""

    AMSTERDAM, HOORN, ROTTERDAM, GERMANY = "52.37 4.9", "52.64 5.06", "51.92 4.48", "51.7 8.2"
    # Outlines in Rijksdriehoek coordinates: squares in Winschoten and Scheemda, both in Oldambt, and in Roosendaal.
    WINSCHOTEN = "MULTIPOLYGON(((264000 574000,266000 574000,266000 576000,264000 576000,264000 574000)))"
    SCHEEMDA = "MULTIPOLYGON(((258000 577000,259000 577000,259000 578000,258000 578000,258000 577000)))"
    ROOSENDAAL = "MULTIPOLYGON(((90000 393000,92000 393000,92000 395000,90000 395000,90000 393000)))"

    @classmethod
    def setUpClass(cls):
        cls.locations = json.loads((Path(fetch_history.REPO_ROOT) / "locations.json").read_text(encoding="utf-8"))
        cls.boundaries = fetch_history.load_boundaries(cls.locations)

    def run_process(self, directory, other_response, *keys, full=True):
        """Run process for the given locations. Only the request for the other bodies has a result."""
        urls = []

        def respond(request, timeout):
            url = unquote(request.full_url)
            urls.append(url)
            return Response(other_response if OTHER_BODIES_QUERY in url else EMPTY_RESPONSE)

        args = SimpleNamespace(
            year=2026, month=11, municipality=None, history_dir=directory, full=full,
            allow_shrink=False, dry_run=False, lookback_months=2, overlap_days=1,
        )
        # The boundaries of all municipalities are needed, also when only a few locations are requested.
        with patch("fetch_history.load_boundaries", return_value=self.boundaries), \
                patch("fetch_history.urlopen", side_effect=respond), redirect_stdout(io.StringIO()):
            result = fetch_history.process(args, {key: self.locations[key] for key in keys}, Mock())
        return result, [url for url in urls if OTHER_BODIES_QUERY in url]

    @staticmethod
    def read(directory, name):
        return json.loads((Path(directory) / "2026" / f"{name}-2026-11.json").read_text(encoding="utf-8"))["publications"]

    def test_name_is_below_the_description(self):
        pubs, _, _ = fetch_history.parse_publications(response_of(other_body_record(1, [self.AMSTERDAM])), "2026-11-01", set())
        self.assertEqual(pubs[0]["title"], "Vergunning 1")
        self.assertEqual(pubs[0]["description"], "Vergunning 1\nDit is een publicatie van Vervoerregio Amsterdam.")

    def test_every_other_body_is_named_but_not_a_government_with_its_own_files(self):
        # Years ago Rijkswaterstaat was sometimes published as a ministry.
        for creator, organisation, suffix in (
            ("Rijkswaterstaat", "dienst en agentschap", "Rijkswaterstaat"),
            ("Rijkswaterstaat", "ministerie", "Rijkswaterstaat"),
            ("Inspectie Leefomgeving en Transport", "dienst en agentschap", "de Inspectie Leefomgeving en Transport"),
            ("Ministerie van Onderwijs, Cultuur en Wetenschap", "ministerie", "het Ministerie van Onderwijs, Cultuur en Wetenschap"),
            ("Ministerie van Defensie", "Ministerie", "het Ministerie van Defensie"),
            ("Rijksdienst voor Ondernemend Nederland", "dienst en agentschap", "de Rijksdienst voor Ondernemend Nederland"),
            (
                "Autoriteit Nucleaire Veiligheid en Stralingsbescherming", "zelfstandig bestuursorgaan",
                "de Autoriteit Nucleaire Veiligheid en Stralingsbescherming",
            ),
            ("TenneT", "nieuwe soort", "TenneT"),
            ("Amsterdam", "gemeente", None),
            ("Amsterdam", "deelgemeente", None),
            ("Utrecht", "provincie", None),
            ("Limburg", "Waterschap", None),
        ):
            with self.subTest(creator=creator, organisation=organisation):
                record = other_body_record(1, [self.AMSTERDAM], creator, organisation=organisation)
                pubs, _, _ = fetch_history.parse_publications(response_of(record), "2026-11-01", set())
                expected = f"Vergunning 1\nDit is een publicatie van {suffix}." if suffix else "Vergunning 1"
                self.assertEqual(pubs[0]["description"], expected)

    def split(self, *records):
        """Return {title: (province, location)} of the publications that have a location."""
        pubs, _, _ = fetch_history.parse_publications(response_of(*records), "2026-11-01", set())
        by_province = fetch_history.split_by_province(pubs, self.boundaries)
        return {pub["title"]: (province, pub["location"]) for province, pubs in by_province.items() for pub in pubs}

    def test_only_a_town_gives_the_center_of_its_municipality(self):
        oldambt, roosendaal = (
            f"{self.locations[key]['center']['lat']} {self.locations[key]['center']['lng']}" for key in ("Oldambt", "Roosendaal")
        )
        self.assertEqual(
            self.split(
                other_body_record(1, [], towns=[self.WINSCHOTEN]),
                other_body_record(2, [], towns=[self.WINSCHOTEN, self.SCHEEMDA]),
                other_body_record(3, [], towns=[self.WINSCHOTEN, self.ROOSENDAAL, self.SCHEEMDA]),
                other_body_record(4, [self.AMSTERDAM], towns=[self.WINSCHOTEN]),
                other_body_record(5, [], towns=["MULTIPOLYGON(((onleesbaar)))"]),
                other_body_record(6, [], towns=["MULTIPOLYGON EMPTY"]),
            ),
            {
                "Vergunning 1": ("Provincie Groningen", [oldambt]),
                "Vergunning 2": ("Provincie Groningen", [oldambt]),
                "Vergunning 3": ("Provincie Groningen", [oldambt, roosendaal]),
                "Vergunning 4": ("Provincie Noord-Holland", [self.AMSTERDAM]),
            },
        )

    def test_town_of_a_municipality_itself_is_still_ignored(self):
        record = other_body_record(1, [], "Oldambt", organisation="gemeente", towns=[self.WINSCHOTEN])
        pubs, _, _ = fetch_history.parse_publications(response_of(record), "2026-11-01", set())
        self.assertEqual((pubs[0]["location"], pubs[0]["towns"]), ([], []))

    def test_point_of_a_town_is_inside_an_irregular_outline(self):
        # Shaped like a U that opens to the west: the middle of the outline is outside.
        outline = "MULTIPOLYGON(((90000 393000,94000 393000,94000 397000,90000 397000,90000 396000,93000 396000,93000 394000,90000 394000,90000 393000)))"
        lat, lng = (float(part) for part in fetch_history.get_town_point(outline).split())
        expected = fetch_history.convert_rijksdriehoek(93500, 395000.01)
        self.assertAlmostEqual(lat, float(expected[0]), places=6)
        self.assertAlmostEqual(lng, float(expected[1]), places=6)

    def test_summary_names_the_bodies_with_a_location(self):
        pubs, _, _ = fetch_history.parse_publications(
            response_of(
                other_body_record(1, [self.AMSTERDAM]), other_body_record(2, []),
                other_body_record(3, [], "Ministerie van Defensie", organisation="ministerie"),
            ),
            "2026-11-01", set(),
        )
        self.assertEqual(
            fetch_history.summarize_bodies(pubs, fetch_history.split_by_province(pubs, self.boundaries)),
            ["Vervoerregio Amsterdam: 1 of 2", "1 bodies without any location: 0 of 1"],
        )

    def test_every_municipality_has_a_boundary(self):
        self.assertEqual(len(self.boundaries), sum(data["type"] == "gemeente" for data in self.locations.values()))
        self.assertEqual(fetch_history.find_province([self.AMSTERDAM], self.boundaries), "Provincie Noord-Holland")
        self.assertEqual(fetch_history.find_province([self.ROTTERDAM], self.boundaries), "Provincie Zuid-Holland")

    def test_province_with_most_points_and_none_without_a_usable_location(self):
        for location, expected in (
            ([self.ROTTERDAM, self.AMSTERDAM, self.HOORN], "Provincie Noord-Holland"),
            ([self.GERMANY, self.ROTTERDAM], "Provincie Zuid-Holland"),
            ([self.GERMANY], None),
            (["onleesbaar"], None),
            ([], None),
        ):
            with self.subTest(location=location):
                self.assertEqual(fetch_history.find_province(location, self.boundaries), expected)

    def test_one_request_for_all_provinces_and_every_publication_in_one_file(self):
        response = response_of(
            other_body_record(1, [self.AMSTERDAM]),
            other_body_record(2, [self.ROTTERDAM], "Metropoolregio Rotterdam Den Haag"),
            other_body_record(3, []),
            other_body_record(4, [self.AMSTERDAM, self.HOORN, self.ROTTERDAM]),
            other_body_record(5, [self.ROTTERDAM], "Rijkswaterstaat", organisation="dienst en agentschap"),
        )
        with tempfile.TemporaryDirectory() as directory:
            (_, _, _, failed), urls = self.run_process(
                directory, response, "Provincie Noord-Holland", "Provincie Zuid-Holland", "Amsterdam"
            )
            titles = {
                name: [pub["title"] for pub in self.read(directory, name)]
                for name in ("provincie-noord-holland", "provincie-zuid-holland", "amsterdam")
            }
        self.assertEqual(failed, [])
        self.assertEqual(len(urls), 1)
        self.assertIn(
            ' AND (c.product-area==officielepublicaties NOT w.organisatietype any "gemeente deelgemeente" '
            'NOT w.organisatietype==provincie NOT w.organisatietype==waterschap NOT w.organisatietype=="staten generaal" '
            'NOT w.organisatietype=="rechterlijke macht" NOT w.organisatietype=="openbaar lichaam voor bedrijf en beroep") sortBy ',
            urls[0],
        )
        self.assertEqual(titles, {
            "provincie-noord-holland": ["Vergunning 1", "Vergunning 4"], "provincie-zuid-holland": ["Vergunning 2", "Vergunning 5"], "amsterdam": [],
        })

    def test_no_request_without_a_province(self):
        with tempfile.TemporaryDirectory() as directory:
            _, urls = self.run_process(directory, response_of(), "Amsterdam")
        self.assertEqual(urls, [])

    def test_failure_leaves_the_provinces_untouched_but_not_the_municipalities(self):
        with tempfile.TemporaryDirectory() as directory:
            (written, _, _, failed), _ = self.run_process(directory, DIAGNOSTIC_RESPONSE, "Provincie Noord-Holland", "Amsterdam")
            files = [path.name for path in (Path(directory) / "2026").iterdir()]
        self.assertEqual(failed, ["provincie-noord-holland"])
        self.assertEqual(written, ["amsterdam 2026-11"])
        self.assertEqual(files, ["amsterdam-2026-11.json"])

    def test_missing_boundary_fails_instead_of_losing_publications(self):
        with patch.object(fetch_history, "REPO_ROOT", tempfile.gettempdir()), redirect_stdout(io.StringIO()):
            self.assertEqual(fetch_history.fetch_other_bodies(self.locations, "2026-11-01", "2026-11-30", Mock(), set()), ({}, False))

    def test_resumes_from_the_province_that_is_the_furthest_behind(self):
        existing = {"urlDoc": "", "urlApi": "", "type": "vergunning", "title": "Bestaand", "description": "", "location": []}
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory) / "2026"
            folder.mkdir()
            for name, day in (("provincie-noord-holland", "20"), ("provincie-zuid-holland", "10")):
                content = fetch_history.render([{"date": f"2026-11-{day}T00:00:00.000Z", **existing}])
                (folder / f"{name}-2026-11.json").write_text(content, encoding="utf-8")
            response = response_of(
                other_body_record(1, [self.AMSTERDAM], day="2026-11-12"),
                other_body_record(2, [self.AMSTERDAM], day="2026-11-21"),
                other_body_record(3, [self.ROTTERDAM], day="2026-11-12"),
            )
            _, urls = self.run_process(directory, response, "Provincie Noord-Holland", "Provincie Zuid-Holland", full=False)
            north, south = (
                [pub["title"] for pub in self.read(directory, name)] for name in ("provincie-noord-holland", "provincie-zuid-holland")
            )
        self.assertIn("dt.available>=2026-11-09 ", urls[0])
        # The first one is before the period of Noord-Holland, which is already complete.
        self.assertEqual(sorted(north), ["Bestaand", "Vergunning 2"])
        self.assertEqual(sorted(south), ["Bestaand", "Vergunning 3"])


if __name__ == "__main__":
    unittest.main()
