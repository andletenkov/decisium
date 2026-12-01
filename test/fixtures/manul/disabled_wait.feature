@url:http://127.0.0.1:4791/disabled.html
Feature: A field that becomes enabled can be filled

  Scenario: Wait, then fill
    When I click "Enable the field"
    And I enter "hello" in the Edit Field and press Enter
    Then I should see "Value changed to: hello"
