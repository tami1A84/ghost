//! 「ゴースト」（@twig の声のAI）の中身。oi-kit の状態機械を、ブラウザの中で動かす。
//!
//! AIの会社との通信、アプリの中身を見る・送る処理、見せてよいかの判断は、すべて JavaScript 側が持つ。
//! APIキーは JavaScript の通信の関数だけが使い、ここへは渡さない。

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use js_sys::{Function, Promise};
use oi_kit_agent::exit_on_error::ExitOnErrorOperation;
use oi_kit_agent::inference::{
    InferenceEffect, InferenceRequestPreparer, InferenceRunner, PreparedInferenceRequest,
};
use oi_kit_agent::machine::{EffectHandler, MachineSession, SessionLoader, StateMachine, Step};
use oi_kit_agent::max_turns::MaxTurnsOperation;
use oi_kit_agent::operation::{messages_since_kickoff, Emitter, InferenceInput, MachineEffect};
use oi_kit_agent::tool::{ToolOperation, ToolProvider};
use oi_kit_agent::tool_approval::{
    confirmation_response_message, ApprovalDecision, ToolApproval, ToolApprovalOperation,
};
use oi_kit_agent::unhandled_tool_calls::UnhandledToolCallsOperation;
use oi_kit_provider_types::base::{MessageStream, Provider};
use oi_kit_provider_types::conversation::message::{
    ActionRequiredData, Message, MessageContent, ToolRequest,
};
use oi_kit_provider_types::conversation::token_usage::{ProviderUsage, Usage};
use oi_kit_provider_types::conversation::Conversation;
use oi_kit_provider_types::errors::ProviderError;
use oi_kit_provider_types::formats::{google, openai_responses};
use oi_kit_provider_types::model::ModelConfig;
use oi_kit_provider_types::permission::Permission;
use oi_kit_provider_types::thinking::ThinkingEffort;
use rmcp::model::{CallToolRequestParams, CallToolResult, ContentBlock, ErrorData, Tool};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;

const MAX_TURNS: u32 = 8;
/// AIに渡す、これまでの話の数（いまの話を含む）
const MAX_TALKS: usize = 10;

/// JavaScript の関数を呼び、約束なら待って、文字列で受け取る。
async fn call_js(f: &Function, args: &[&str]) -> Result<String, String> {
    let list = js_sys::Array::new();
    for arg in args {
        list.push(&JsValue::from_str(arg));
    }
    let text = |e: JsValue| {
        e.dyn_ref::<js_sys::Error>()
            .map(|e| String::from(e.message()))
            .or_else(|| e.as_string())
            .unwrap_or_else(|| "error".into())
    };
    let value = f.apply(&JsValue::NULL, &list).map_err(text)?;
    let value = JsFuture::from(Promise::resolve(&value)).await.map_err(text)?;
    value.as_string().ok_or_else(|| "not a string".into())
}

#[derive(Clone, Copy, PartialEq)]
enum Company {
    OpenAi,
    Gemini,
}

struct JsProvider {
    company: Company,
    send: Function,
}

impl JsProvider {
    fn request(&self, m: &ModelConfig, system: &str, msgs: &[Message], tools: &[Tool]) -> Result<Value> {
        match self.company {
            Company::OpenAi => openai_responses::create_responses_request(m, system, msgs, tools),
            Company::Gemini => google::create_request(m, system, msgs, tools),
        }
    }

    fn response(&self, body: Value) -> Result<(Message, Usage)> {
        Ok(match self.company {
            Company::OpenAi => {
                let r: openai_responses::ResponsesApiResponse = serde_json::from_value(body)?;
                (openai_responses::responses_api_to_message(&r)?, openai_responses::get_responses_usage(&r))
            }
            Company::Gemini => {
                let usage = google::get_usage(&body).unwrap_or_default();
                (google::response_to_message(body)?, usage)
            }
        })
    }
}

#[async_trait(?Send)]
impl Provider for JsProvider {
    fn get_name(&self) -> &str {
        match self.company {
            Company::OpenAi => "openai",
            Company::Gemini => "google",
        }
    }

    async fn stream(
        &self,
        model: &ModelConfig,
        system: &str,
        messages: &[Message],
        tools: &[Tool],
    ) -> Result<MessageStream, ProviderError> {
        let body = self
            .request(model, system, messages, tools)
            .map_err(|e| ProviderError::ExecutionError(e.to_string()))?;
        // JavaScript は {status, body} を返す。status 0 はつながらなかったとき。
        let reply = call_js(&self.send, &[&model.model_name, &body.to_string()])
            .await
            .map_err(ProviderError::NetworkError)?;
        let reply: Value = serde_json::from_str(&reply)
            .map_err(|e| ProviderError::RequestFailed(e.to_string()))?;
        let status = reply["status"].as_u64().unwrap_or(0);
        let details = || format!("HTTP {status}");
        match status {
            200..=299 => {}
            0 => return Err(ProviderError::NetworkError("offline".into())),
            401 | 403 => return Err(ProviderError::Authentication(details())),
            429 => return Err(ProviderError::RateLimitExceeded { details: details(), retry_delay: None }),
            500.. => return Err(ProviderError::ServerError(details())),
            _ => return Err(ProviderError::RequestFailed(details())),
        }
        let (message, usage) = self
            .response(reply["body"].clone())
            .map_err(|e| ProviderError::RequestFailed(e.to_string()))?;
        let usage = ProviderUsage::new(model.model_name.clone(), usage);
        Ok(Box::pin(futures::stream::once(async move { Ok((Some(message), Some(usage))) })))
    }
}

enum Effect {
    Message(Box<Message>),
    Usage,
}
impl From<Message> for Effect {
    fn from(m: Message) -> Self {
        Effect::Message(Box::new(m))
    }
}
impl InferenceEffect for Effect {
    fn record_usage(_: ProviderUsage) -> Self {
        Effect::Usage
    }
}
impl MachineEffect for Effect {
    fn ensure_message_ids(&mut self) {
        if let Effect::Message(m) = self {
            if m.id.is_none() {
                **m = (**m).clone().with_generated_id_if_missing();
            }
        }
    }
}

#[derive(Clone)]
struct Session(Conversation);
impl MachineSession for Session {
    fn id(&self) -> &str {
        "twig"
    }
    fn conversation(&self) -> Option<&Conversation> {
        Some(&self.0)
    }
}

#[derive(Clone)]
struct Store(Rc<RefCell<Conversation>>);

#[async_trait(?Send)]
impl SessionLoader<Session> for Store {
    async fn load(&self, _: &str) -> Result<Session> {
        Ok(Session(self.0.borrow().clone()))
    }
}
#[async_trait(?Send)]
impl EffectHandler<Session, Effect> for Store {
    async fn apply_effects(&self, _: &Session, effects: &mut [Effect], _: &Emitter) -> Result<()> {
        let mut conversation = self.0.borrow_mut();
        for effect in effects {
            if let Effect::Message(message) = effect {
                conversation.push((**message).clone());
            }
        }
        Ok(())
    }
}

/// 話し方の決まりは、毎回 JavaScript から受け取る（今日の日付が入るため）。
struct Rules(String);
#[async_trait(?Send)]
impl InferenceRequestPreparer<Session> for Rules {
    async fn prepare(&self, _: &Session, _: &Conversation, input: InferenceInput) -> Result<PreparedInferenceRequest> {
        Ok(PreparedInferenceRequest {
            system_prompt: self.0.clone(),
            tools: input.tools,
            additional_messages: Vec::new(),
        })
    }
}

struct JsTools {
    tools: Vec<Tool>,
    run: Function,
}
#[async_trait(?Send)]
impl ToolProvider<Session> for JsTools {
    async fn tools(&self, _: &Session) -> Result<Vec<Tool>> {
        Ok(self.tools.clone())
    }
    async fn call(&self, _: &Session, id: &str, call: CallToolRequestParams, _: &Emitter) -> Result<CallToolResult, ErrorData> {
        let args = Value::Object(call.arguments.unwrap_or_default()).to_string();
        Ok(match call_js(&self.run, &[&call.name, &args, id]).await {
            Ok(text) => CallToolResult::success(vec![ContentBlock::text(text)]),
            Err(text) => CallToolResult::error(vec![ContentBlock::text(text)]),
        })
    }
}

/// 見せてよいか、してよいかを JavaScript にたずねる。答えは "allow"、"ask"、それ以外は断る理由。
struct Gate(Function);
#[async_trait(?Send)]
impl ToolApproval<Session> for Gate {
    async fn check(&self, _: &Session, _: &Conversation, requests: &[&ToolRequest]) -> Result<Vec<ApprovalDecision>> {
        let mut out = Vec::new();
        for request in requests {
            let decision = match &request.tool_call {
                Ok(call) => {
                    let args = Value::Object(call.arguments.clone().unwrap_or_default()).to_string();
                    call_js(&self.0, &[&call.name, &args]).await.unwrap_or_else(|e| e)
                }
                Err(e) => e.to_string(),
            };
            out.push(match decision.as_str() {
                "allow" => ApprovalDecision::Allow,
                "ask" => ApprovalDecision::Ask { prompt: None },
                reason => ApprovalDecision::Deny { reason: reason.to_string() },
            });
        }
        Ok(out)
    }
}

#[wasm_bindgen]
pub struct Engine {
    company: Company,
    model: ModelConfig,
    tools: Vec<Tool>,
    store: Store,
    cancel: RefCell<CancellationToken>,
    send: Function,
    run: Function,
    check: Function,
}

fn js<E: std::fmt::Display>(e: E) -> JsValue {
    js_sys::Error::new(&e.to_string()).into()
}

#[wasm_bindgen]
impl Engine {
    /// config: {company, model, tools:[{name, description, inputSchema}]}
    #[wasm_bindgen(constructor)]
    pub fn new(config: &str, send: Function, run: Function, check: Function) -> Result<Engine, JsValue> {
        let config: Value = serde_json::from_str(config).map_err(js)?;
        let company = match config["company"].as_str() {
            Some("openai") => Company::OpenAi,
            Some("gemini") => Company::Gemini,
            _ => return Err(js("unknown company")),
        };
        let tools = serde_json::from_value(config["tools"].clone()).map_err(js)?;
        let model = ModelConfig::new(config["model"].as_str().unwrap_or_default())
            .with_max_tokens(Some(4096))
            .with_thinking_effort(ThinkingEffort::Low);
        Ok(Engine {
            company, model, tools, send, run, check,
            store: Store(Rc::new(RefCell::new(Conversation::empty()))),
            cancel: RefCell::new(CancellationToken::new()),
        })
    }

    /// 話しかける。返る JSON は status() のとおり。
    pub async fn prompt(&self, rules: String, text: String) -> Result<String, JsValue> {
        self.tidy();
        self.store.0.borrow_mut().push(Message::user().with_text(text).with_generated_id());
        self.go(rules).await
    }

    /// 確認に答える。すべてに答えるまで、AIも道具も動かない。
    pub async fn answer(&self, rules: String, id: String, yes: bool) -> Result<String, JsValue> {
        let permission = if yes { Permission::AllowOnce } else { Permission::DenyOnce };
        self.store.0.borrow_mut().push(confirmation_response_message(&id, permission));
        self.go(rules).await
    }

    pub fn stop(&self) {
        self.cancel.borrow().cancel();
    }

    pub fn clear(&self) {
        *self.store.0.borrow_mut() = Conversation::empty();
    }
}

impl Engine {
    /// 次の話に移る前に、返事のない道具の呼び出しを閉じ、古い話を落とす。
    fn tidy(&self) {
        let mut conversation = self.store.0.borrow_mut();
        let mut open: Vec<String> = Vec::new();
        for content in conversation.messages().iter().flat_map(|m| &m.content) {
            match content {
                MessageContent::ToolRequest(r) => open.push(r.id.clone()),
                MessageContent::ToolResponse(r) => open.retain(|id| id != &r.id),
                _ => {}
            }
        }
        for id in open {
            let result = CallToolResult::error(vec![ContentBlock::text("途中で止まりました。実行していません。")]);
            conversation.push(Message::user().with_tool_response(id, Ok(result)).with_generated_id());
        }
        let starts: Vec<usize> = conversation.messages().iter().enumerate()
            .filter(|(_, m)| m.role == rmcp::model::Role::User && m.content.iter().any(|c| matches!(c, MessageContent::Text(_))))
            .map(|(i, _)| i).collect();
        if starts.len() >= MAX_TALKS {
            let kept = conversation.messages()[starts[starts.len() + 1 - MAX_TALKS]..].to_vec();
            *conversation = Conversation::new_unvalidated(kept);
        }
    }

    async fn go(&self, rules: String) -> Result<String, JsValue> {
        let cancel = CancellationToken::new();
        *self.cancel.borrow_mut() = cancel.clone();
        let approval = ToolApprovalOperation::new(Arc::new(Gate(self.check.clone())))
            .with_declined_message("本人が「やめる」を選びました。実行していません。");
        let tools = ToolOperation::new()
            .with_provider(Arc::new(JsTools { tools: self.tools.clone(), run: self.run.clone() }));
        let provider = JsProvider { company: self.company, send: self.send.clone() };
        let inference = InferenceRunner::<Session, Effect>::new(Arc::new(provider), self.model.clone())
            .with_request_preparer(Arc::new(Rules(rules)));
        let machine = StateMachine::new(
            vec![
                Step::Operation(Arc::new(ExitOnErrorOperation)),
                Step::Operation(Arc::new(approval)),
                Step::Operation(Arc::new(tools)),
                Step::Operation(Arc::new(MaxTurnsOperation::new(MAX_TURNS))),
                Step::Operation(Arc::new(UnhandledToolCallsOperation::new())),
                Step::Inference(Arc::new(inference)),
            ],
            cancel.clone(),
        );
        let (tx, _rx) = mpsc::unbounded_channel();
        let emit = Emitter::new(tx, cancel);
        machine.run(&self.store, "twig", &emit).await.map_err(js)?;
        self.status().map_err(js)
    }

    /// {state:"done", text} | {state:"confirm", asks:[{id,name,args}]} | {state:"error", kind, detail}
    fn status(&self) -> Result<String> {
        let conversation = self.store.0.borrow();
        let turn = messages_since_kickoff(&conversation)?;
        let last = turn.last().ok_or_else(|| anyhow!("empty"))?;
        if let Some(error) = last.error() {
            return Ok(json!({"state": "error", "kind": error.kind, "detail": error.message}).to_string());
        }
        let mut asks: Vec<(String, Value)> = Vec::new();
        for content in turn.iter().flat_map(|m| &m.content) {
            match content {
                MessageContent::ActionRequired(a) => match &a.data {
                    ActionRequiredData::ToolConfirmation { id, tool_name, arguments, .. } => asks.push((
                        id.clone(),
                        json!({"id": id, "name": tool_name, "args": arguments}),
                    )),
                    ActionRequiredData::ToolConfirmationResponse { id, .. } => asks.retain(|(i, _)| i != id),
                    _ => {}
                },
                MessageContent::ToolResponse(r) => asks.retain(|(i, _)| i != &r.id),
                _ => {}
            }
        }
        if !asks.is_empty() {
            let asks: Vec<Value> = asks.into_iter().map(|(_, v)| v).collect();
            return Ok(json!({"state": "confirm", "asks": asks}).to_string());
        }
        let text = turn.iter().rev()
            .find(|m| m.role == rmcp::model::Role::Assistant && m.is_user_visible())
            .map(|m| m.as_concat_text()).unwrap_or_default();
        Ok(json!({"state": "done", "text": text}).to_string())
    }
}
