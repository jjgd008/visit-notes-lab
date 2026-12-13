# Visit Notes Lab

A student competition demo for practicing what to ask at a healthcare visit. Use fictional scenarios only. It doesn’t diagnose, prescribe, interpret results, or triage.

## Try it locally

Run `python3 server.py` and open <http://127.0.0.1:8790>. No model or external account is needed to try the practice questions. When Jaaiva Studio is running locally on port 8766 with a ready checkpoint, this adapter can ask it for questions for the selected fictional scenario. Unusable model responses are not shown.

The hosted demo uses a browser-side Naive Bayes classifier trained on 34 original fictional sample prompts. It classifies a topic or abstains. A small server API returns prepared replies and labels them as examples; the classifier does not generate medical advice. The browser sends a scenario ID, not what you type. There are no accounts or conversation storage in the app.

Hosted model setup: add `OPENROUTER_API_KEY` as a secret environment variable in Render, not in the repository. Only fixed, app-written fictional scenarios and prompts are sent. The model ranks prepared question choices; no generated clinical advice is rendered. Optionally add the dedicated `INKLING_OPENROUTER_API_KEY` with a non-resetting limit of $50 or less. The server checks the limit before paid calls. Inkling is never called with the free key; free Gemma and Free Models Router remain fallbacks. Without a key or available quota it returns the prepared guide.

## Deploy on Render

1. Push this folder to a **private** GitHub repository and grant Render access to that repo.
2. In the Render Dashboard, choose **New → Blueprint** and select the repository. The included `render.yaml` creates one Node web service on the free plan. Its build runs the tests; its health check is `/api/status`.
3. Open the Render URL and try a practice scenario. The Render URL is public even though the source repo is private. Only fictional examples belong here. The free service can take longer to load after it goes idle.

No GPU, database, API key, or model weights are needed for the hosted demo. This version pairs its topic classifier with prepared examples. It does not connect to your computer or run Jaaiva B1. To test the same startup locally, run `npm test && npm start`.

## Test it

With Node 24, run `npm test`. It builds the shared backend and checks the pages, scenario responses and input validation. `npm run dev` serves the built Worker for preview.

Sources: [MedlinePlus](https://medlineplus.gov/talkingwithyourdoctor.html) and the [National 911 Program](https://www.911.gov/calling-911/).

Built with AI coding assistance from Timmy. Check the competition’s disclosure rules before submitting.
