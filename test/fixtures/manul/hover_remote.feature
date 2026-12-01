@url:http://127.0.0.1:4791/hover_remote.html
Feature: A pointer acts on what is under it inside a remote frame

  Scenario: Self-replacing and redrawn links in a remote frame
    When I click the "Swap me" link
    Then I should see "clicked"
    When I click the "Ticker" link
    Then I should see "ticked"
