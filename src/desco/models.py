"""Data types shared by the Desco modules."""

from dataclasses import dataclass
from enum import Enum


class Verdict(Enum):
    """The answer to "is this product OK for a coeliac?"."""

    SAFE = "SAFE"
    NOT_SAFE = "NOT_SAFE"
    CANT_CONFIRM = "CANT_CONFIRM"


@dataclass
class Decision:
    """A verdict on one product, with the reasons behind it."""

    verdict: Verdict
    reasons: list[str]
    product_name: str
    barcode: str  # Text, because barcodes can start with zero.


@dataclass
class Product:
    """The Open Food Facts data the rules need, with tags kept as received.

    Missing fields become an empty string or list.
    """

    barcode: str
    name: str
    ingredients_text: str
    allergens_tags: list[str]
    traces_tags: list[str]
    labels_tags: list[str]
    raw: dict  # The whole API response, for debugging.
