"""Text normalization for TTS synthesis (PT-BR and EN).

Raw numbers, currency, percentages and abbreviations are a frequent source of
mispronunciation in neural TTS, especially in Brazilian Portuguese. This
module expands them to spoken form before synthesis. It is intentionally
dependency-free so every engine runner (Qwen, Kokoro, Chatterbox) can share
the exact same behavior offline.
"""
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


def normalize_text(text: str, language: str) -> str:
    """Expand numbers/currency/abbreviations for the target language.

    ``language`` accepts engine names ("portuguese", "english", "auto") and
    codes ("pt", "pt-br", "en", "en-us", "en-gb"). Unknown/auto text only
    gets whitespace cleanup so mixed-language input is not mangled.
    """
    cleaned = re.sub(r"\s+", " ", str(text or "")).strip()
    key = str(language or "").strip().lower()
    if key in ("pt", "pt-br", "portuguese", "português"):
        return re.sub(r"\s+", " ", _normalize_pt(cleaned)).strip()
    if key in ("en", "en-us", "en-gb", "english"):
        return re.sub(r"\s+", " ", _normalize_en(cleaned)).strip()
    return cleaned
