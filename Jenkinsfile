// Production deploy of the AWS Lambda function `picsee-mcp`:
// pick a branch or tag -> check and package -> (opt-in) confirm and deploy.
// Only the code is replaced; environment variables and settings are left alone.
pipeline {
  agent none

  parameters {
    gitParameter(
      name: 'GIT_REF',
      type: 'PT_BRANCH_TAG',
      defaultValue: 'main',
      branchFilter: 'origin/(.*)',
      tagFilter: '*',
      sortMode: 'DESCENDING_SMART',
      selectedValue: 'DEFAULT',
      quickFilterEnabled: true,
      description: 'Branch or tag to package. Use main for a release'
    )
    booleanParam(
      name: 'DEPLOY_AFTER_BUILD',
      defaultValue: false,
      description: 'Deploy to production after packaging (asks for confirmation). Off = check and package only'
    )
  }

  options {
    skipDefaultCheckout(true)
    disableConcurrentBuilds()
    timeout(time: 90, unit: 'MINUTES')
    buildDiscarder(logRotator(numToKeepStr: '20'))
  }

  environment {
    AWS_REGION     = 'us-east-1'
    FUNCTION_NAME  = 'picsee-mcp'
    // Handler of the live function; the file name inside the zip must match it
    LAMBDA_HANDLER = 'index.handler'
    NODE_IMAGE     = 'public.ecr.aws/docker/library/node:24.22.3-trixie-slim'
    PNPM           = 'npx -y pnpm@10.2.1'
    PUBLIC_URL     = 'https://api.picsee.io/mcp'
    INITIALIZE     = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"jenkins","version":"1"}}}'
  }

  stages {
    // Fail early if this host cannot deploy. Uses the host role, no keys in here
    stage('Check deploy access') {
      when {
        beforeAgent true
        expression { params.DEPLOY_AFTER_BUILD }
      }
      agent { label 'master' }
      steps {
        sh '''
          set -eu
          command -v curl
          command -v openssl
          # Always use the host role, never credentials stored on the host
          unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE
          export AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_CONFIG_FILE=/dev/null AWS_DEFAULT_REGION="$AWS_REGION" AWS_PAGER=""
          handler=$(aws lambda get-function-configuration --function-name "$FUNCTION_NAME" --query Handler --output text)
          if [ "$handler" != "$LAMBDA_HANDLER" ]; then
            echo "Live handler is $handler, expected ${LAMBDA_HANDLER}" >&2
            exit 1
          fi
          mkdir -p "$WORKSPACE_TMP"
          sha=$(aws lambda get-function-configuration --function-name "$FUNCTION_NAME" --query CodeSha256 --output text)
          aws lambda list-versions-by-function --function-name "$FUNCTION_NAME" --query "Versions[?CodeSha256=='$sha'].[Version,LastModified,Description] | [-1]" --output text > "$WORKSPACE_TMP/live-note"
        '''
        script {
          env.LIVE_NOTE = readFile("${env.WORKSPACE_TMP}/live-note").trim().replace('\t', ', ')
        }
      }
    }

    stage('Package') {
      agent { label 'npm-docker-builder-arm' }
      stages {
        stage('Checkout') {
          steps {
            script {
              // Reuse the repository and credentials of the job, but fetch every branch and
              // tag so GIT_REF can differ from the ref this Jenkinsfile was loaded from
              def remotes = scm.userRemoteConfigs.collect { remote ->
                def remoteName = remote.name ?: 'origin'
                [
                  url: remote.url,
                  credentialsId: remote.credentialsId,
                  name: remoteName,
                  refspec: "+refs/heads/*:refs/remotes/${remoteName}/* +refs/tags/*:refs/tags/*"
                ]
              }
              def scmVars = checkout scmGit(
                branches: [[name: params.GIT_REF]],
                extensions: [
                  [$class: 'PruneStaleBranch'],
                  [$class: 'CloneOption', honorRefspec: false, noTags: false, shallow: false, timeout: 10]
                ],
                userRemoteConfigs: remotes
              )
              if (!fileExists('scripts/package-lambda.mjs')) {
                error "${params.GIT_REF} predates scripts/package-lambda.mjs and cannot be deployed by this job"
              }
              env.GIT_SHA = scmVars.GIT_COMMIT.take(8)
              currentBuild.displayName = "#${env.BUILD_NUMBER} ${params.GIT_REF} ${env.GIT_SHA}"
            }
          }
        }

        stage('Check and package') {
          steps {
            sh '''
              set -eu
              # Run as the current user so no root-owned files are left in the workspace
              node_sh() {
                docker run --rm --init -u "$(id -u):$(id -g)" -e HOME=/tmp -e CI=true -v "$WORKSPACE:/work" -w /work "$NODE_IMAGE" sh -c "$1"
              }
              node_sh "$PNPM install --frozen-lockfile && $PNPM check"
              node_sh "node scripts/package-lambda.mjs"
            '''
            stash name: 'lambda', includes: 'dist/lambda.zip,dist/version'
          }
        }
      }
    }

    // Waits for a person without holding an agent
    stage('Confirm') {
      when { expression { params.DEPLOY_AFTER_BUILD } }
      steps {
        timeout(time: 30, unit: 'MINUTES') {
          input message: "Deploy ${params.GIT_REF} (${env.GIT_SHA}) to production ${env.FUNCTION_NAME}? Live now: ${env.LIVE_NOTE}", ok: 'Deploy'
        }
      }
    }

    stage('Deploy production') {
      when {
        beforeAgent true
        expression { params.DEPLOY_AFTER_BUILD }
      }
      agent { label 'master' }
      steps {
        dir('lambda-deploy') {
          deleteDir()
          unstash 'lambda'
          // Traffic goes straight to the latest code (no alias), so an update is live at once;
          // if the check fails, the previous code is put back.
          // Every aws call needs --query: the full responses contain environment variables
          sh '''
            set +x
            set -eu
            # Always use the host role, never credentials stored on the host
            unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE
            export AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_CONFIG_FILE=/dev/null AWS_DEFAULT_REGION="$AWS_REGION" AWS_PAGER=""

            live() { aws lambda get-function-configuration --function-name "$FUNCTION_NAME" --query "$1" --output text; }
            sha_of() { openssl dgst -sha256 -binary "$1" | openssl base64 -A; }
            update() {
              aws lambda update-function-code --function-name "$FUNCTION_NAME" --zip-file "fileb://$1" --query CodeSha256 --output text &&
                aws lambda wait function-updated --function-name "$FUNCTION_NAME"
            }
            # A new build must report its version; after a rollback any version will do
            check_once() {
              reply=$(curl -sS -m 20 -X POST "$PUBLIC_URL" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d "$INITIALIZE") || return 1
              case "$1" in
                new) want="$(cat dist/version)" ;;
                *) want= ;;
              esac
              case "$reply" in
                *'"serverInfo"'*'"version":"'"$want"*) echo "${PUBLIC_URL} ok ${want}" ;;
                *) echo "${PUBLIC_URL} unexpected reply: $(printf %s "$reply" | cut -c1-200)"; return 1 ;;
              esac
            }
            check() {
              for i in 1 2 3 4 5 6 7 8 9 10; do
                if check_once "$1"; then return 0; fi
                sleep 3
              done
              return 1
            }

            if [ "$(live Handler)" != "$LAMBDA_HANDLER" ]; then
              echo "Live handler is now $(live Handler), not deploying" >&2
              exit 1
            fi
            old_sha=$(live CodeSha256)
            new_sha=$(sha_of dist/lambda.zip)
            if [ "$old_sha" = "$new_sha" ]; then
              echo "This build is already live"
              check new
              exit 0
            fi

            # Publish the live code as a version and download it, for rolling back
            old=$(aws lambda publish-version --function-name "$FUNCTION_NAME" --code-sha256 "$old_sha" --description "before Jenkins $BUILD_NUMBER" --query Version --output text)
            curl -fsS -o old.zip "$(aws lambda get-function --function-name "$FUNCTION_NAME" --qualifier "$old" --query Code.Location --output text)"
            if [ "$(sha_of old.zip)" != "$old_sha" ]; then
              echo "The downloaded copy differs from the live code, not deploying" >&2
              exit 1
            fi
            echo "Previous code kept as version $old"

            if update dist/lambda.zip && check new; then
              version=$(aws lambda publish-version --function-name "$FUNCTION_NAME" --code-sha256 "$new_sha" --description "$GIT_REF $GIT_SHA (Jenkins $BUILD_NUMBER)" --query Version --output text) || version="(not published, but the new code is live)"
              echo "Deployed, published as version $version"
              exit 0
            fi

            if [ "$(live CodeSha256)" = "$old_sha" ]; then
              echo "Update failed, the previous code is still live" >&2
              exit 1
            fi
            echo "Check failed, rolling back to version $old" >&2
            if update old.zip && check old; then
              echo "Rolled back" >&2
            else
              echo "Rollback failed too, act now. The previous code is version $old" >&2
            fi
            exit 1
          '''
        }
      }
      post {
        always {
          dir('lambda-deploy') { deleteDir() }
        }
      }
    }
  }
}
