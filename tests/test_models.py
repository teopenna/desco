from desco.models import Decision, Verdict


def test_decision_holds_verdict_and_product():
    decision = Decision(
        verdict=Verdict.CANT_CONFIRM,
        reasons=["No ingredient list found"],
        product_name="Example biscuits",
        barcode="0012345678905",
    )

    assert decision.verdict is Verdict.CANT_CONFIRM
    assert decision.reasons == ["No ingredient list found"]
    assert decision.product_name == "Example biscuits"
    assert decision.barcode == "0012345678905"
