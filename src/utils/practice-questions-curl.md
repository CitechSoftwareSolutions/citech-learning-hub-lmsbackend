# Practice Questions Verification

Set `BASE_URL` to the API host and use IDs from the seeded database.

```bash
# A student with no progress gets unreviewed questions and no correctness data.
curl "$BASE_URL/api/students/$STUDENT_ID/practice-questions?course_id=$COURSE_ID&module_id=$MODULE_ID&page=1&limit=20"

# Check a correct MCQ answer.
curl -X POST "$BASE_URL/api/practice-questions/$QUESTION_ID/check" \\
  -H "Content-Type: application/json" \\
  -d "{\"student_id\":$STUDENT_ID,\"selected_option_id\":$CORRECT_OPTION_ID}"

# Refetch: the question now has is_reviewed=true and the selected option,
# while is_correct remains absent from the list response.
curl "$BASE_URL/api/students/$STUDENT_ID/practice-questions?course_id=$COURSE_ID&module_id=$MODULE_ID"

# Check an incorrect answer.
curl -X POST "$BASE_URL/api/practice-questions/$QUESTION_ID/check" \\
  -H "Content-Type: application/json" \\
  -d "{\"student_id\":$STUDENT_ID,\"selected_option_id\":$INCORRECT_OPTION_ID}"

# An option belonging to another question returns HTTP 422.
curl -i -X POST "$BASE_URL/api/practice-questions/$QUESTION_ID/check" \\
  -H "Content-Type: application/json" \\
  -d "{\"student_id\":$STUDENT_ID,\"selected_option_id\":$OTHER_QUESTION_OPTION_ID}"
```