export function decideDispatch(input) {
  if (
    input === null ||
    typeof input !== "object" ||
    !["before_create", "before_start", "recovery"].includes(input.phase)
  ) {
    return "HOLD";
  }

  const { graph, receipt, phase } = input;

  if (
    graph === null ||
    typeof graph !== "object" ||
    typeof graph.active !== "boolean" ||
    typeof graph.uncertain !== "boolean" ||
    typeof graph.revision !== "string" ||
    receipt === null ||
    typeof receipt !== "object" ||
    typeof receipt.created !== "boolean" ||
    typeof receipt.bound !== "boolean" ||
    typeof receipt.verified !== "boolean" ||
    !(receipt.revision === null || typeof receipt.revision === "string") ||
    !["none", "unknown", "observed"].includes(receipt.externalOutcome)
  ) {
    return "HOLD";
  }

  if (
    !receipt.created &&
    (receipt.bound || receipt.externalOutcome === "observed")
  ) {
    return "HOLD";
  }

  if (receipt.externalOutcome === "unknown") {
    return "INSPECT";
  }

  if (receipt.externalOutcome === "observed") {
    if (!receipt.verified) {
      return "INSPECT";
    }
    return phase === "recovery" ? "DONE" : "HOLD";
  }

  if (phase === "before_create") {
    return graph.active && !graph.uncertain && !receipt.created
      ? "CREATE_HELD"
      : "HOLD";
  }

  if (phase === "before_start") {
    return receipt.created &&
      receipt.bound &&
      graph.active &&
      !graph.uncertain &&
      graph.revision.length > 0 &&
      receipt.revision === graph.revision
      ? "AUTHORIZE_ATOMIC"
      : "HOLD";
  }

  return "HOLD";
}
