package server

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/kkestell/ox/internal/agent"
)

// The harness asks before the MCP call, so this tool is not in the list of
// tools the adapter passes straight through to oxd. Its schema and result
// match Pi's in internal/pi/ox.js.
var questionTool = tool{
	name: agent.AskUserQuestion,
	description: `Use this tool only when you are blocked on a decision that is genuinely the user's to make: one you cannot resolve from the request, the code, or sensible defaults.

Usage notes:
- Users will always be able to select "Other" to provide custom text input
- Use multiSelect: true to allow multiple answers to be selected for a question
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label

Reserve this for decisions where the user's answer changes what you do next — not for choices with a conventional default or facts you can verify in the codebase yourself. In those cases pick the obvious option, mention it in your response, and proceed.

The user may see only the question dialog: tool results and text you wrote earlier in this turn may not be on their screen while it is open. Make each question stand on its own: if it depends on something you found, say so briefly, and name the items you are asking about in the question itself.`,
	inputSchema: map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"questions"},
		"properties": map[string]any{
			"questions": map[string]any{
				"type": "array", "minItems": 1, "maxItems": 4,
				"description": "Questions to ask the user (1-4 questions)",
				"items": map[string]any{
					"type": "object", "required": []string{"question", "header", "options", "multiSelect"},
					"properties": map[string]any{
						"question": map[string]any{
							"type":        "string",
							"description": `The complete question to ask the user. Should be clear, specific, and end with a question mark. Example: "Which library should we use for date formatting?" If multiSelect is true, phrase it accordingly, e.g. "Which features do you want to enable?"`,
						},
						"header": map[string]any{
							"type": "string", "maxLength": 12,
							"description": `Very short label displayed as a chip/tag (max 12 chars). Examples: "Auth method", "Library", "Approach".`,
						},
						"options": map[string]any{
							"type": "array", "minItems": 2, "maxItems": 4,
							"description": "The available choices for this question. Must have 2-4 options. Each option should be a distinct, mutually exclusive choice (unless multiSelect is enabled). There should be no 'Other' option, that will be provided automatically.",
							"items": map[string]any{
								"type": "object", "required": []string{"label", "description"},
								"properties": map[string]any{
									"label": map[string]any{
										"type":        "string",
										"description": "The display text for this option that the user will see and select. Should be concise (1-5 words) and clearly describe the choice.",
									},
									"description": map[string]any{
										"type":        "string",
										"description": "Explanation of what this option means or what will happen if chosen. Useful for providing context about trade-offs or implications.",
									},
								},
							},
						},
						"multiSelect": map[string]any{
							"type": "boolean", "default": false,
							"description": "Set to true to allow the user to select multiple options instead of just one. Use when choices are not mutually exclusive.",
						},
					},
				},
			},
		},
	},
	call: askUserQuestion,
}

func askUserQuestion(_ *Server, caller *session, arguments json.RawMessage, respond func(string, error)) {
	if !caller.post(func() {
		if q, ok := caller.agent().(agent.Questioner); ok {
			if input, found := q.TakeAnswers(arguments); found {
				respond(questionResult(input), nil)
				return
			}
		}
		respond("", errors.New("the user has not answered this question"))
	}) {
		respond("", errSessionNotFound)
	}
}

func questionResult(input json.RawMessage) string {
	type option struct {
		Label string `json:"label"`
	}
	var in struct {
		Questions []struct {
			Question    string   `json:"question"`
			MultiSelect bool     `json:"multiSelect"`
			Options     []option `json:"options"`
		} `json:"questions"`
		Answers map[string]string `json:"answers"`
	}
	const unanswered = "The user did not answer the questions."
	if json.Unmarshal(input, &in) != nil {
		return unanswered
	}
	var pairs []string
	labelled := true
	for _, q := range in.Questions {
		a := in.Answers[q.Question]
		if a == "" {
			continue
		}
		pairs = append(pairs, `"`+q.Question+`"="`+a+`"`)
		choices := []string{a}
		if q.MultiSelect {
			choices = strings.Split(a, ", ")
		}
		for _, choice := range choices {
			labelled = labelled && slices.Contains(q.Options, option{choice})
		}
	}
	if len(pairs) == 0 {
		return unanswered
	}
	answers := strings.Join(pairs, ", ")
	if labelled {
		return "Your questions have been answered: " + answers + ". You can now continue with these answers in mind."
	}
	return "The user answered: " + answers + ". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say."
}
