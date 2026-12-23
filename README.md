# Desco
 
Desco is an AI assistant for households where some members are coeliac and others are not: shared meal planning and product checks against gluten-free rules.
 
> **This is a learning project.** I'm using it to learn AI engineering on a real problem: RAG, agents, memory and evaluation. It's in an early stage, there is no runnable code yet, and it isn't meant for real use.
 
## The core idea
 
The LLM reads and explains, deterministic rules decide. When the evidence isn't enough, the answer is "can't confirm", never a guess.
 
## Tech stack
 
Python, LangGraph and Azure.
 
## Development

Install [uv](https://docs.astral.sh/uv/), then set up the project and run the checks:

```sh
uv sync
uv run pytest
uv run ruff check
```

## Data

Product data comes from [Open Food Facts](https://world.openfoodfacts.org). The database is available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/), its contents under the [Database Contents License (DbCL)](https://opendatacommons.org/licenses/dbcl/1-0/), and product images under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). The recorded responses in `tests/fixtures/` come from there too.

## Disclaimer
 
Desco gives food information, not medical advice. Always check the label.
 
## License
 
To be decided.

