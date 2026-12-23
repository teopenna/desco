"""Product data: look up a product and its ingredients."""

import json
import os
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from desco.models import Product

API_URL = "https://world.openfoodfacts.org/api/v3/product"
FIELDS = (
    "code",
    "product_name",
    "ingredients_text",
    "allergens_tags",
    "traces_tags",
    "labels_tags",
)
TIMEOUT_SECONDS = 10


class ProductLookupError(Exception):
    """The lookup failed, so we don't know whether the product exists."""


def get_product(barcode: str) -> Product | None:
    """Fetch one product from Open Food Facts, or None if it isn't there.

    Makes a single request and never retries: the API allows 15 product
    reads per minute per IP. Raises ProductLookupError if the lookup fails.
    """
    # ASCII digits only: the barcode becomes part of the URL.
    if not (barcode.isascii() and barcode.isdigit()):
        raise ProductLookupError(f"Invalid barcode {barcode!r}: use digits only.")

    data = _fetch(barcode)
    result = data.get("result")
    result_id = result.get("id") if isinstance(result, dict) else None
    if result_id == "product_not_found":
        return None

    product = data.get("product")
    if not isinstance(product, dict) or not product:
        raise ProductLookupError(
            f"Open Food Facts returned no product data (result: {result_id})."
        )

    return Product(
        barcode=product.get("code") or barcode,
        name=product.get("product_name") or "",
        ingredients_text=product.get("ingredients_text") or "",
        allergens_tags=product.get("allergens_tags") or [],
        traces_tags=product.get("traces_tags") or [],
        labels_tags=product.get("labels_tags") or [],
        raw=data,
    )


def _fetch(barcode: str) -> dict:
    contact = os.environ.get("DESCO_CONTACT_EMAIL", "").strip()
    if not contact:
        raise ProductLookupError(
            "DESCO_CONTACT_EMAIL is not set. Open Food Facts asks every client "
            "for a contact address."
        )

    query = urlencode({"fields": ",".join(FIELDS)}, safe=",")
    request = Request(
        f"{API_URL}/{barcode}?{query}",
        headers={"User-Agent": f"Desco/0.1 ({contact})"},
    )
    try:
        try:
            with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                body = response.read()
        except HTTPError as error:
            # An unknown barcode is a 404 with a normal JSON body.
            if error.code != 404:
                raise ProductLookupError(
                    f"Open Food Facts returned HTTP {error.code}. Try again later."
                ) from error
            with error:
                body = error.read()
    except TimeoutError as error:
        raise ProductLookupError("Open Food Facts took too long to answer.") from error
    except (OSError, HTTPException) as error:
        if isinstance(getattr(error, "reason", None), TimeoutError):
            message = "Open Food Facts took too long to answer."
        else:
            message = "Could not reach Open Food Facts. Check your connection."
        raise ProductLookupError(message) from error

    try:
        data = json.loads(body)
    except ValueError as error:
        raise ProductLookupError(
            "Open Food Facts returned a response that isn't JSON."
        ) from error
    if not isinstance(data, dict):
        raise ProductLookupError("Open Food Facts returned an unexpected response.")
    return data
