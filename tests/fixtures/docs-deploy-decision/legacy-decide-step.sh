SHOULD_DEPLOY=false
if [ "$EVENT_NAME" = "push" ] && [ "$GITHUB_REF" = "refs/heads/main" ]; then
  SHOULD_DEPLOY=true
elif [ "$EVENT_NAME" = "workflow_dispatch" ] && [ "$MANUAL_DEPLOY" = "true" ]; then
  SHOULD_DEPLOY=true
fi
echo "should_deploy=$SHOULD_DEPLOY" >> "$GITHUB_OUTPUT"
