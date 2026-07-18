; nvim-treesitter-context (nvim-treesitter/nvim-treesitter-context): the first
; line of each captured node is shown as sticky context. Every ERA block/branch
; header is a single line, so no @context.end is needed.

(function) @context

; IF: the `IF <cond>` line (via if_block) plus the active branch's header.
(if_block) @context
(elseif_clause) @context
(else_clause) @context

; SELECTCASE: the `SELECTCASE <expr>` line plus the active CASE header.
(selectcase_block) @context
(case_clause) @context
(caseelse_clause) @context

; Loops and other blocks — their first line is the opener.
(for_block) @context
(while_block) @context
(repeat_block) @context
(do_block) @context
(trycatch_block) @context
(data_block) @context
(datalist_block) @context
(trylist_block) @context
(noskip_block) @context
