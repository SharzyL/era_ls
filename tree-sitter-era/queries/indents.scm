; Indentation for ERA (Emuera Basic), nvim-treesitter format. Block bodies and
; function bodies indent; the branch/closer keyword lines dedent.
[
  (function)
  (if_block)
  (selectcase_block)
  (repeat_block)
  (for_block)
  (while_block)
  (do_block)
  (trycatch_block)
  (data_block)
  (datalist_block)
  (trylist_block)
  (noskip_block)
] @indent.begin

; The clause / closer keywords sit at the block's own indent level.
(if_block (control_keyword) @indent.branch)
(if_block (elseif_clause (control_keyword) @indent.branch))
(if_block (else_clause (control_keyword) @indent.branch))
(selectcase_block (case_clause (control_keyword) @indent.branch))
(selectcase_block (caseelse_clause (control_keyword) @indent.branch))
(selectcase_block (control_keyword) @indent.branch)

[
  (control_keyword)
] @indent.end
