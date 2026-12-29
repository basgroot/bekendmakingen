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
        self.assertEqual(sum("w.organisatietype==provincie" in url for url in urls), 1)
        self.assertEqual(sum("w.organisatietype==waterschap" in url for url in urls), 1)
        self.assertEqual(sum('any "gemeente deelgemeente"' in url for url in urls), 1)


if __name__ == "__main__":
    unittest.main()
