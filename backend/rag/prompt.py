"""Step 3 of answering: "augment" the question with retrieved context.

This is the 'A' in RAG. The LLM never searches anything itself: we paste the
retrieved chunks into its prompt and instruct it to answer from them only.
"""

# The citation rule is worded for small models. With llama3.2:3b on 8 handbook and manual questions,
# 10 runs each, "after each fact, cite..." was followed in 71 of 80 answers and this wording in 80.
# On the 66 answerable big-document questions (3 runs each) the two are close: 190 and 186 of 198.
# A plain "end every sentence with..." also made the model cite sources for "I don't know".
SYSTEM_RAG = """You are a careful assistant that answers questions using ONLY the provided context.
Rules:
- If the context does not contain the answer, reply: "I don't know based on the provided documents."
- End every sentence that states a fact with the number of its source in square brackets, e.g. [1] or [2][3], even if there is only one source or the answer is one short sentence.
- Be concise and do not invent details."""

SYSTEM_NO_RAG = "You are a helpful assistant. Answer the question concisely."


def format_context(hits: list[dict]) -> str:
    if not hits:
        return "(no relevant context was found)"
    return "\n\n".join(
        f"[{i}] (source: {h['document']}, chunk {h['chunk_index']})\n{h['content']}"
        for i, h in enumerate(hits, 1)
    )


def build_messages(question: str, hits: list[dict], system: str | None = None) -> list[dict]:
    user = f"Context:\n{format_context(hits)}\n\nQuestion: {question}"
    return [
        {"role": "system", "content": system or SYSTEM_RAG},
        {"role": "user", "content": user},
    ]


def build_messages_no_rag(question: str) -> list[dict]:
    return [
        {"role": "system", "content": SYSTEM_NO_RAG},
        {"role": "user", "content": question},
    ]
