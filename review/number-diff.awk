# Puts the line number in the new version of the file before each line of a diff that
# has one. Claude Code numbers the lines of the diff itself, and the reviewer reported
# those numbers instead.
#
# Counts each hunk's lines, because a removed or added line can look like a header.
/^@@ -[0-9]+(,[0-9]+)? \+[0-9]+(,[0-9]+)? @@/ {
  split($2, before, ","); old = $2 ~ /,/ ? before[2] : 1
  split($3, after, ","); new = $3 ~ /,/ ? after[2] : 1
  line = substr(after[1], 2)
  print; next
}
old <= 0 && new <= 0 { print; next }
/^-/ { old--; print "       " $0; next }
/^\\/ { print "       " $0; next }
!/^\+/ { old-- }
{ new--; printf "%6d %s\n", line++, $0 }
