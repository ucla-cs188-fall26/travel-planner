import json
import os
import time
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI, OpenAIError
from pydantic import BaseModel, ValidationError

load_dotenv(Path(__file__).with_name('.env'))


class LLMError(RuntimeError):
    pass


WEB_SEARCH = {
    'tools': [{'type': 'openrouter:web_search',
               'parameters': {'engine': 'exa', 'max_results': 3, 'max_total_results': 3}}],
    'max_tool_calls': 1,
}

PROVIDER_ROUTING = {'provider': {'sort': 'throughput'}}


def configured() -> bool:
    return bool(os.getenv('API_KEY') and os.getenv('MODEL'))


def ask_text(prompt: str, system: str = 'You are a travel planner.', web: bool = False,
             attempt: int = 1) -> str:
    if not configured():
        raise LLMError('Set API_KEY and MODEL in backend/.env before planning.')
    # Lazy initialization lets health checks and solver tests run without credentials.
    started = time.perf_counter()
    outcome = 'error'
    try:
        with OpenAI(api_key=os.environ['API_KEY'], base_url=os.getenv('BASE_URL'),
                    timeout=60.0, max_retries=0) as client:
            if web:
                response = client.responses.create(
                    model=os.environ['MODEL'], instructions=system, input=prompt,
                    extra_body={**WEB_SEARCH, **PROVIDER_ROUTING},
                )
                content = response.output_text
            else:
                reply = client.chat.completions.create(
                    model=os.environ['MODEL'],
                    messages=[{'role': 'system', 'content': system},
                              {'role': 'user', 'content': prompt}],
                    extra_body=PROVIDER_ROUTING,
                )
                content = reply.choices[0].message.content if reply.choices else None
        outcome = 'ok'
    except OpenAIError as exc:
        raise LLMError('The LLM provider could not complete the request. Check the server credentials/model or retry.') from exc
    finally:
        print(f"[timing] llm web={'on' if web else 'off'} attempt={attempt} "
              f"{time.perf_counter() - started:.2f}s {outcome}", flush=True)
    if not content:
        raise LLMError('The LLM returned an empty response. Please retry.')
    return content.strip()


def _clean(text: str) -> str:
    text = text.strip()
    if text.startswith('```'):
        text = text.split('\n', 1)[1] if '\n' in text else ''
        text = text.rsplit('```', 1)[0]
    return text.strip()


def ask_json(prompt: str, schema: type[BaseModel], retries: int = 1, web: bool = False):
    system = ('Return only valid JSON matching this schema. No markdown or explanation.\n'
              + json.dumps(schema.model_json_schema()))
    for attempt in range(retries + 1):
        raw = ask_text(prompt, system=system, web=web and attempt == 0, attempt=attempt + 1)
        try:
            return schema.model_validate_json(_clean(raw))
        except ValidationError as exc:
            if attempt == retries:
                raise LLMError('The LLM returned invalid planning constraints. Please retry.') from exc
            fields = [f"{e['loc']}: {e['msg']}" for e in exc.errors()[:10]]
            prompt += '\nYour last response failed validation at: ' + ', '.join(fields)
