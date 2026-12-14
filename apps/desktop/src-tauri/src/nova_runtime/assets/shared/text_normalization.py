"""Text normalization for TTS synthesis (PT-BR and EN).

Raw numbers, currency, percentages and abbreviations are a frequent source of
mispronunciation in neural TTS, especially in Brazilian Portuguese. This
module expands them to spoken form before synthesis. It is intentionally
dependency-free so every engine runner (Qwen, Kokoro, Chatterbox) can share
the exact same behavior offline.
"""
import json
import os
import re

_PT_UNITS = [
    "zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito",
    "nove", "dez", "onze", "doze", "treze", "quatorze", "quinze", "dezesseis",
    "dezessete", "dezoito", "dezenove",
]
_PT_TENS = [
    "", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta",
    "setenta", "oitenta", "noventa",
]
_PT_HUNDREDS = [
    "", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos",
    "seiscentos", "setecentos", "oitocentos", "novecentos",
]

_EN_UNITS = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight",
    "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen",
    "sixteen", "seventeen", "eighteen", "nineteen",
]
_EN_TENS = [
    "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy",
    "eighty", "ninety",
]


def _pt_below_1000(number: int) -> str:
    if number == 100:
        return "cem"
    hundreds, rest = divmod(number, 100)
    parts = []
    if hundreds:
        parts.append(_PT_HUNDREDS[hundreds])
    if rest:
        if rest < 20:
            parts.append(_PT_UNITS[rest])
        else:
            tens, unit = divmod(rest, 10)
            parts.append(_PT_TENS[tens] + (f" e {_PT_UNITS[unit]}" if unit else ""))
    return " e ".join(parts)


def pt_number_to_words(number: int) -> str:
    if number < 0:
        return "menos " + pt_number_to_words(-number)
    if number < 1000:
        return _pt_below_1000(number)
    scales = [
        (1_000_000_000, "bilhão", "bilhões"),
        (1_000_000, "milhão", "milhões"),
        (1_000, "mil", "mil"),
    ]
    for value, singular, plural in scales:
        if number >= value:
            head, rest = divmod(number, value)
            head_words = "" if (value == 1000 and head == 1) else pt_number_to_words(head) + " "
            words = head_words + (singular if head == 1 else plural)
            if rest:
                joiner = " e " if rest < 100 or rest % 100 == 0 else " "
                words += joiner + pt_number_to_words(rest)
            return words
    return _pt_below_1000(number)


def _en_below_1000(number: int) -> str:
    hundreds, rest = divmod(number, 100)
    parts = []
    if hundreds:
        parts.append(f"{_EN_UNITS[hundreds]} hundred")
    if rest:
        if rest < 20:
            parts.append(_EN_UNITS[rest])
        else:
            tens, unit = divmod(rest, 10)
            parts.append(_EN_TENS[tens] + (f"-{_EN_UNITS[unit]}" if unit else ""))
    return " ".join(parts)


def en_number_to_words(number: int) -> str:
    if number < 0:
        return "minus " + en_number_to_words(-number)
    if number < 1000:
        return _en_below_1000(number)
    for value, label in ((1_000_000_000, "billion"), (1_000_000, "million"), (1_000, "thousand")):
        if number >= value:
            head, rest = divmod(number, value)
            words = f"{en_number_to_words(head)} {label}"
            if rest:
                words += " " + en_number_to_words(rest)
            return words
    return _en_below_1000(number)


def _digits_spelled(digits: str, language: str) -> str:
    units = _PT_UNITS if language == "pt" else _EN_UNITS
    return " ".join(units[int(digit)] for digit in digits)


def _decimal_to_words(integer_part: str, fraction_part: str, language: str) -> str:
    integer_value = int(integer_part.replace(".", "").replace(",", "") or "0")
    if language == "pt":
        words = pt_number_to_words(integer_value)
        if fraction_part:
            words += " vírgula " + _digits_spelled(fraction_part, "pt")
        return words
    words = en_number_to_words(integer_value)
    if fraction_part:
        words += " point " + _digits_spelled(fraction_part, "en")
    return words



# ---------------------------------------------------------------------------
# PT-BR pronunciation dictionary
#
# Neural TTS engines (Qwen3-TTS clone, Chatterbox) sometimes misplace stress
# or open closed vowels in Brazilian Portuguese, especially in mixed PT/EN
# text (micro-lessons narrated in PT with English examples): "você" came out
# as "VOCÁ". Syllable hyphenation forces the correct stress/timbre without
# changing the spoken word. Only words with a clear failure mode are listed:
# oxytone words ending in closed -ê/-ês, nasal -ão/-ém endings and a few
# proparoxytones from the lesson domain. Monosyllables (é, já, não, são) are
# deliberately NOT rewritten: respelling them tends to make things worse.
#
# Users can override or extend this map with a JSON file (the app creates
# ``pronunciation-dictionary.json`` in its data directory and passes its path
# to the runners). Format: {"você": "vo-cê", "palavra": "pa-la-vra"}.
# An empty string value disables a built-in rewrite.
PT_PRONUNCIATION = {
    "você": "vo-cê",
    "vocês": "vo-cês",
    "inglês": "in-glês",
    "português": "por-tu-guês",
    "francês": "fran-cês",
    "japonês": "ja-po-nês",
    "chinês": "chi-nês",
    "então": "en-tão",
    "lição": "li-ção",
    "atenção": "a-ten-ção",
    "questão": "ques-tão",
    "informação": "in-for-ma-ção",
    "pronúncia": "pro-nún-cia",
    "também": "tam-bém",
    "porém": "po-rém",
    "ninguém": "nin-guém",
    "alguém": "al-guém",
    "parabéns": "pa-ra-béns",
    "vocabulário": "vo-ca-bu-lá-rio",
    "exercício": "e-xer-cí-cio",
}

_dictionary_cache = {"path": None, "mtime": None, "entries": None}


def _load_pronunciation_dictionary(path):
    """Built-in entries merged with the user's JSON overrides (cached)."""
    if not path:
        return PT_PRONUNCIATION
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return PT_PRONUNCIATION
    cache = _dictionary_cache
    if cache["path"] == path and cache["mtime"] == mtime and cache["entries"] is not None:
        return cache["entries"]
    entries = dict(PT_PRONUNCIATION)
    try:
        with open(path, encoding="utf-8") as handle:
            user_entries = json.load(handle)
        if isinstance(user_entries, dict):
            for word, spoken in user_entries.items():
                if isinstance(word, str) and isinstance(spoken, str):
                    entries[word.strip().lower()] = spoken.strip()
    except (OSError, ValueError):
        pass  # A broken user file must never break synthesis.
    cache.update(path=path, mtime=mtime, entries=entries)
    return entries


def apply_pronunciation_dictionary(text: str, dictionary_path=None) -> str:
    """Rewrite known PT-BR trouble words to syllabified spoken form.

    Matching is whole-word and case-aware: "Você" -> "Vo-cê",
    "VOCÊ" -> "VO-CÊ". An empty replacement disables the rewrite.
    """
    entries = _load_pronunciation_dictionary(dictionary_path)
    if not entries:
        return text
    pattern = re.compile(
        r"\b(" + "|".join(re.escape(word) for word in sorted(entries, key=len, reverse=True)) + r")\b",
        re.IGNORECASE,
    )

    def replace(match: re.Match) -> str:
        original = match.group(0)
        spoken = entries.get(original.lower(), "")
        if not spoken:
            return original
        if original.isupper():
            return spoken.upper()
        if original[:1].isupper():
            return spoken[:1].upper() + spoken[1:]
        return spoken

    return pattern.sub(replace, text)


_PT_MARKERS = {
    "você", "não", "então", "também", "inglês", "português", "lição",
    "pronúncia", "atenção", "questão", "olha", "vamos", "agora", "isso",
    "essa", "esse", "para", "com", "uma", "que", "porque", "quando",
    "exemplo", "palavra", "frase", "significa", "quer", "dizer",
}
_EN_MARKERS = {
    "the", "you", "and", "this", "that", "with", "for", "are", "have",
    "will", "your", "what", "when", "example", "means", "word", "let",
    "look", "now", "today", "learn", "english", "sentence",
}


def detect_pt_en(text: str) -> str:
    """Cheap PT vs EN guess for mixed micro-lesson text: "pt", "en" or "".

    Accented characters and PT stopwords vote for Portuguese; EN stopwords
    vote for English. Used when the UI language is Auto so Portuguese
    narration with English examples still gets PT normalization instead of
    none at all (and Chatterbox does not inherit the reference language).
    """
    words = re.findall(r"[A-Za-zÀ-ÿ']+", str(text or "").lower())
    if not words:
        return ""
    pt_score = sum(2 for word in words if word in _PT_MARKERS)
    pt_score += sum(1 for word in words if any(ch in word for ch in "ãõçêôáéíóúà"))
    en_score = sum(2 for word in words if word in _EN_MARKERS)
    if pt_score > en_score:
        return "pt"
    if en_score > pt_score:
        return "en"
    return ""


def _normalize_pt(text: str) -> str:
    # Currency: R$ 1.234,56 / R$ 50
    def currency(match: re.Match) -> str:
        integer_part, cents = match.group(1), match.group(2)
        reais = int(integer_part.replace(".", ""))
        words = pt_number_to_words(reais) + (" real" if reais == 1 else " reais")
        if cents and int(cents):
            centavos = int(cents.ljust(2, "0")[:2])
            words += " e " + pt_number_to_words(centavos) + (" centavo" if centavos == 1 else " centavos")
        return words

    text = re.sub(r"R\$\s*(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d{1,2}))?", currency, text)
    text = re.sub(r"US\$\s*(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d{1,2}))?",
                  lambda m: pt_number_to_words(int(m.group(1).replace(".", ""))) + " dólares", text)
    # Percentages: 25% / 2,5%
    text = re.sub(
        r"(\d+(?:\.\d{3})*)(?:,(\d+))?\s*%",
        lambda m: _decimal_to_words(m.group(1), m.group(2) or "", "pt") + " por cento",
        text,
    )
    # Ordinals: 1º, 2ª
    text = re.sub(r"\b(\d+)\s*º", lambda m: pt_number_to_words(int(m.group(1))) + "º", text)
    # Decimals with comma: 3,14 (but not thousands already handled above)
    text = re.sub(r"\b(\d+),(\d+)\b",
                  lambda m: _decimal_to_words(m.group(1), m.group(2), "pt"), text)
    # Thousands with dot: 1.000 / 12.345.678
    text = re.sub(r"\b\d{1,3}(?:\.\d{3})+\b",
                  lambda m: pt_number_to_words(int(m.group(0).replace(".", ""))), text)
    # Plain integers (years are read as full numbers in PT-BR, which is fine)
    text = re.sub(r"\b\d+\b", lambda m: pt_number_to_words(int(m.group(0))), text)
    abbreviations = {
        r"\bDr\.": "Doutor", r"\bDra\.": "Doutora", r"\bSr\.": "Senhor",
        r"\bSra\.": "Senhora", r"\bProf\.": "Professor", r"\bProfa\.": "Professora",
        r"\betc\.": "etcétera", r"\bpág\.": "página", r"\bAv\.": "Avenida",
    }
    for pattern, replacement in abbreviations.items():
        text = re.sub(pattern, replacement, text)
    text = text.replace("&", " e ")
    return text


def _normalize_en(text: str) -> str:
    def currency(match: re.Match) -> str:
        integer_part, cents = match.group(1), match.group(2)
        dollars = int(integer_part.replace(",", ""))
        words = en_number_to_words(dollars) + (" dollar" if dollars == 1 else " dollars")
        if cents and int(cents):
            cent_value = int(cents.ljust(2, "0")[:2])
            words += " and " + en_number_to_words(cent_value) + (" cent" if cent_value == 1 else " cents")
        return words

    text = re.sub(r"\$\s*(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?", currency, text)
    text = re.sub(
        r"(\d+(?:,\d{3})*)(?:\.(\d+))?\s*%",
        lambda m: _decimal_to_words(m.group(1), m.group(2) or "", "en") + " percent",
        text,
    )
    # Decimals: 3.14
    text = re.sub(r"\b(\d+)\.(\d+)\b",
                  lambda m: _decimal_to_words(m.group(1), m.group(2), "en"), text)
    text = re.sub(r"\b\d{1,3}(?:,\d{3})+\b",
                  lambda m: en_number_to_words(int(m.group(0).replace(",", ""))), text)
    text = re.sub(r"\b\d+\b", lambda m: en_number_to_words(int(m.group(0))), text)
    abbreviations = {
        r"\bMr\.": "Mister", r"\bMrs\.": "Missus", r"\bMs\.": "Miss",
        r"\bDr\.": "Doctor", r"\bProf\.": "Professor", r"\bSt\.": "Street",
        r"\bAve\.": "Avenue", r"\betc\.": "etcetera", r"\be\.g\.": "for example",
        r"\bi\.e\.": "that is",
    }
    for pattern, replacement in abbreviations.items():
        text = re.sub(pattern, replacement, text)
    text = text.replace("&", " and ")
    return text


def normalize_text(text: str, language: str, dictionary_path=None) -> str:
    """Expand numbers/currency/abbreviations for the target language.

    ``language`` accepts engine names ("portuguese", "english", "auto") and
    codes ("pt", "pt-br", "en", "en-us", "en-gb"). In auto mode the PT/EN
    balance of the text decides, so Portuguese narration with English
    examples (micro-lessons) still gets PT normalization. The PT-BR
    pronunciation dictionary is applied in every mode: its entries are
    accented Portuguese words that do not collide with English vocabulary.
    """
    cleaned = re.sub(r"\s+", " ", str(text or "")).strip()
    key = str(language or "").strip().lower()
    if key in ("pt", "pt-br", "portuguese", "português"):
        cleaned = _normalize_pt(cleaned)
    elif key in ("en", "en-us", "en-gb", "english"):
        cleaned = _normalize_en(cleaned)
    else:
        detected = detect_pt_en(cleaned)
        if detected == "pt":
            cleaned = _normalize_pt(cleaned)
        elif detected == "en":
            cleaned = _normalize_en(cleaned)
    cleaned = apply_pronunciation_dictionary(cleaned, dictionary_path)
    return re.sub(r"\s+", " ", cleaned).strip()
