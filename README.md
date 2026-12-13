# Visit Notes Lab

A student competition demo for practicing what to ask at a healthcare visit. It doesn’t diagnose, prescribe, interpret results, or triage.

## Try it locally

Run `python3 server.py` and open <http://127.0.0.1:8790>. No model or external account is needed to try the practice questions. When Jaaiva Studio is running locally on port 8766 with a ready checkpoint, this adapter can ask it for questions for the selected fictional scenario. Unusable model responses are not shown.

The hosted demo uses a browser-side Naive Bayes classifier trained on 34 original fictional sample prompts. It classifies a topic or abstains. The server asks a hosted model to write questions for that scenario, and uses labeled prepared examples if the model fails. Sample buttons send only a scenario ID. Typed chat goes to OpenRouter when you click Send; don’t submit identifying or health details. Greetings and supported follow-up questions run in the browser and use the active scenario until you clear the chat. There are no accounts or persistent conversation storage.

Hosted model setup: add `OPENROUTER_API_KEY` as a secret environment variable in Render, not in the repository. Sample questions use fixed fictional prompts; direct chat sends text when Send is clicked. The model generates original visit-prep questions. The server checks their format and rejects clinical language; no medical advice is intended. The only hosted routes are free Gemma 4 31B and free Nemotron 3.5 Lightning. Without a key or available quota it returns the prepared guide.

## Deploy on Render

1. Push this folder to a **private** GitHub repository and grant Render access to that repo.
2. In the Render Dashboard, choose **New → Blueprint** and select the repository. The included `render.yaml` creates one Node web service on the free plan. Its build runs the tests; its health check is `/api/status`.
3. Open the Render URL and try a practice scenario. The Render URL is public even though the source repo is private. Leave out identifying and personal health details. The free service can take longer to load after it goes idle.

No GPU, database, or model weights are needed. The hosted model needs an API key; practice mode works without one. This version pairs its topic classifier with prepared examples. It does not connect to your computer or run Jaaiva B1. To test the same startup locally, run `npm test && npm start`.

## Test it

With Node 24, run `npm test`. It builds the shared backend and checks the pages, scenario responses and input validation. `npm run dev` serves the built Worker for preview.

Sources: [MedlinePlus](https://medlineplus.gov/talkingwithyourdoctor.html) and the [National 911 Program](https://www.911.gov/calling-911/).

Built with AI coding assistance from Timmy. Check the competition’s disclosure rules before submitting.

Health topic search uses the public [MedlinePlus Web Service](https://medlineplus.gov/about/developers/webservices/), not the chat model. It links directly to source pages.

The hospital finder uses the [CMS Medicare hospital directory](https://data.cms.gov/provider-data/dataset/xubh-q36u) retrieved December 13, 2026, for exact U.S. ZIP matches. It is not a distance ranking or a real-time availability tool.
