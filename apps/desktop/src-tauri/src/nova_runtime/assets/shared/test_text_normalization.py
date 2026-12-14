"""Unit tests for text_normalization (run: python3 -m unittest test_text_normalization)."""
import json
import os
import tempfile
import unittest

from text_normalization import apply_pronunciation_dictionary, detect_pt_en, normalize_text


class PronunciationDictionaryTests(unittest.TestCase):
    def test_voce_rewrite(self):
        self.assertEqual(normalize_text("Você ainda traduz since só como desde?", "pt"),
                         "Vo-cê ainda traduz since só como desde?")

    def test_case_preserved(self):
        self.assertEqual(apply_pronunciation_dictionary("você Você VOCÊ"), "vo-cê Vo-cê VO-CÊ")

    def test_whole_word_only(self):
        self.assertEqual(apply_pronunciation_dictionary("vocês"), "vo-cês")

    def test_domain_words(self):
        out = normalize_text("Então, a lição de inglês e português: atenção à pronúncia, também.", "pt")
        self.assertEqual(out, "En-tão, a li-ção de in-glês e por-tu-guês: a-ten-ção à pro-nún-cia, tam-bém.")

    def test_monosyllables_untouched(self):
        self.assertEqual(normalize_text("É isso, já não são três.", "pt"),
                         "É isso, já não são três.")

    def test_applies_in_english_mode_for_embedded_pt(self):
        self.assertIn("vo-cê", normalize_text("Say você now", "en"))

    def test_user_dictionary_override_and_disable(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as handle:
            json.dump({"você": "", "since": "sínce"}, handle)
            path = handle.name
        try:
            self.assertEqual(apply_pronunciation_dictionary("você since", path), "você sínce")
        finally:
            os.unlink(path)

    def test_broken_user_dictionary_never_breaks(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            handle.write("{not json")
            path = handle.name
        try:
            self.assertEqual(apply_pronunciation_dictionary("você", path), "vo-cê")
        finally:
            os.unlink(path)


class AutoDetectionTests(unittest.TestCase):
    def test_mixed_lesson_is_pt(self):
        text = "Você ainda traduz since só como desde? Olha esses seis usos: I've lived here since 2020. Moro aqui desde então."
        self.assertEqual(detect_pt_en(text), "pt")
        self.assertIn("Vo-cê", normalize_text(text, "auto"))

    def test_english_text_is_en(self):
        self.assertEqual(detect_pt_en("Today we learn what this word means for you"), "en")

    def test_auto_pt_numbers_expanded(self):
        self.assertIn("seis", normalize_text("Olha esses 6 usos que você não conhecia", "auto"))


if __name__ == "__main__":
    unittest.main()
