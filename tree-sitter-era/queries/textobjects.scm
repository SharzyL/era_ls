; Text objects for ERA (Emuera Basic), nvim-treesitter-textobjects format.
(function) @function.outer

; A function's "inner" is its body: everything after the header line.
(function
  (function_header)
  .
  (_)* @function.inner)

(parameter) @parameter.inner

[
  (if_block)
  (selectcase_block)
  (repeat_block)
  (for_block)
  (while_block)
  (do_block)
  (trycatch_block)
] @block.outer

(funcall
  "("
  .
  (arguments) @call.inner)
(funcall) @call.outer
