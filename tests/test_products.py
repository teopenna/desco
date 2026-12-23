import io
import json
from http.client import IncompleteRead
from pathlib import Path
from urllib.error import HTTPError, URLError

import pytest

from desco import products
from desco.products import ProductLookupError, get_product

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(autouse=True)
def contact(monkeypatch):
    monkeypatch.setenv("DESCO_CONTACT_EMAIL", "test@example.com")


@pytest.fixture
def fake_api(monkeypatch):
    """Replace the network with one canned answer and record the requests."""
    requests = []

    def install(body=b"", status=200, error=None):
        def fake_urlopen(request, timeout):
            requests.append((request, timeout))
            if error:
                raise error
            if status != 200:
                raise HTTPError(request.full_url, status, "", {}, io.BytesIO(body))
            return io.BytesIO(body)

        monkeypatch.setattr(products, "urlopen", fake_urlopen)
        return requests

    install(error=AssertionError("unexpected network call"))
    return install


def read_fixture(name):
    return (FIXTURES / f"{name}.json").read_bytes()


@pytest.mark.parametrize(
    ("fixture", "barcode", "name", "ingredients", "allergens", "traces", "label"),
    [
        (
            "gluten_free_label",
            "8076809545457",
            "Penne Rigate Senza Glutine",
            "Farina di mais bianco",
            ["en:none"],
            ["en:none"],
            True,
        ),
        (
            "wheat_pasta",
            "8008343200660",
            "Penne Rigate N°66",
            "Semola di grano duro",
            ["en:gluten"],
            ["en:soybeans"],
            False,
        ),
        (
            "gluten_traces",
            "8001420002782",
            "Nero venere",
            "Riso Venere Integrale",
            [],
            ["en:gluten", "en:soybeans"],
            False,
        ),
        (
            "rice_no_label",
            "8001860190513",
            "Riso integrale",
            "Riso integrale",
            [],
            [],
            False,
        ),
        (
            "oats",
            "8001120828958",
            "Fiocchi d'avena integrale",
            "Fiocchi di avena integrale",
            [],
            ["en:milk", "en:nuts", "en:soybeans"],
            False,
        ),
    ],
)
def test_reads_recorded_product(
    fake_api, fixture, barcode, name, ingredients, allergens, traces, label
):
    body = read_fixture(fixture)
    fake_api(body)

    product = get_product(barcode)

    assert product.barcode == barcode
    assert product.name == name
    assert product.ingredients_text.startswith(ingredients)
    assert product.allergens_tags == allergens
    assert product.traces_tags == traces
    assert ("en:no-gluten" in product.labels_tags) is label
    assert product.raw == json.loads(body)


def test_unknown_barcode_returns_none(fake_api):
    fake_api(read_fixture("not_found"), status=404)

    assert get_product("5000108022756") is None


def test_sends_one_request_with_contact_and_fields(fake_api):
    requests = fake_api(read_fixture("oats"))

    get_product("8001120828958")

    [(request, timeout)] = requests
    assert request.full_url == (
        "https://world.openfoodfacts.org/api/v3/product/8001120828958"
        "?fields=code,product_name,ingredients_text,"
        "allergens_tags,traces_tags,labels_tags"
    )
    assert request.get_header("User-agent") == "Desco/0.1 (test@example.com)"
    assert timeout == products.TIMEOUT_SECONDS


def test_missing_fields_become_empty(fake_api):
    fake_api(b'{"result": {"id": "product_found"}, "product": {"code": "123"}}')

    product = get_product("123")

    assert product.name == ""
    assert product.ingredients_text == ""
    assert product.allergens_tags == []
    assert product.traces_tags == []
    assert product.labels_tags == []


@pytest.mark.parametrize(
    ("error", "message"),
    [
        (URLError(ConnectionRefusedError()), "Could not reach"),
        (ConnectionResetError(), "Could not reach"),
        (IncompleteRead(b""), "Could not reach"),
        (URLError(TimeoutError()), "too long"),
        (TimeoutError(), "too long"),
    ],
)
def test_network_failure_is_a_clear_error_without_retry(fake_api, error, message):
    requests = fake_api(error=error)

    with pytest.raises(ProductLookupError, match=message):
        get_product("123")
    assert len(requests) == 1


@pytest.mark.parametrize("status", [429, 503])
def test_http_failure_is_a_clear_error_without_retry(fake_api, status):
    requests = fake_api(b"<!DOCTYPE html>", status=status)

    with pytest.raises(ProductLookupError, match=f"HTTP {status}"):
        get_product("123")
    assert len(requests) == 1


@pytest.mark.parametrize(
    ("body", "status", "message"),
    [
        (b"<!DOCTYPE html>", 200, "isn't JSON"),
        (b"<!DOCTYPE html>", 404, "isn't JSON"),
        (b"[]", 200, "unexpected response"),
        (b'{"result": {"id": "other"}}', 404, "no product data"),
    ],
)
def test_bad_response_is_an_error_not_a_missing_product(
    fake_api, body, status, message
):
    fake_api(body, status=status)

    with pytest.raises(ProductLookupError, match=message):
        get_product("123")


@pytest.mark.parametrize("barcode", ["", "12a", "12/34", "１２３"])
def test_invalid_barcode_is_rejected_before_any_request(fake_api, barcode):
    with pytest.raises(ProductLookupError, match="Invalid barcode"):
        get_product(barcode)


def test_missing_contact_is_rejected_before_any_request(fake_api, monkeypatch):
    monkeypatch.delenv("DESCO_CONTACT_EMAIL")

    with pytest.raises(ProductLookupError, match="DESCO_CONTACT_EMAIL"):
        get_product("123")
