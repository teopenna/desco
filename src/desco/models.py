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
